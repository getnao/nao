import type { LlmSelectedModel, UserRole } from '@nao/shared/types';

import { adminAgent } from '../agents/profiles/admin';
import { canUseAdminAgent } from '../agents/profiles/admin-access';
import { analyticsAgent } from '../agents/profiles/analytics';
import { automationEditorAgent } from '../agents/profiles/automation-editor';
import { contextEditorAgent } from '../agents/profiles/context-editor';
import type { AgentProfile } from '../agents/profiles/types';
import type { DBProject } from '../db/abstractSchema';
import { env, noProjectMessage } from '../env';
import * as automationQueries from '../queries/automation.queries';
import * as chatQueries from '../queries/chat.queries';
import * as projectQueries from '../queries/project.queries';
import * as userQueries from '../queries/user.queries';
import type { AgentRequest } from '../types/chat';
import { HandlerError } from '../utils/error';
import { isOpenProject } from '../utils/open-projects';
import { resolveEditedAutomation } from './automation-editor.service';
import { canRoleReceiveChatFeedback } from './automation-feedback-trigger.service';
import { assertProjectCloudBillingAccess } from './cloud-billing-access.service';
import { assertCanEditContextFromChat } from './context-editor.service';
import { describeShownContextHubPage } from './context-hub-shown-page.service';
import { authorizeExampleAgentRun, getExampleProjectForNewChat } from './onboarding/example-agent-run';

export interface AgentRunRequest {
	userId: string;
	currentProject: DBProject | null;
	body: AgentRequest;
}

export interface AuthorizedAgentRunRequest extends AgentRunRequest {
	projectId: string;
}

/** A run whose project access and billing are already checked, with the agent profile it may use. */
export interface AgentRun {
	projectId: string;
	profile: AgentProfile;
	model: LlmSelectedModel | undefined;
	unbilledManagedAiUsage: boolean;
	userRole?: UserRole;
	seatVerified?: boolean;
	/** Gives back what the run reserved when it fails before streaming. */
	release?: () => Promise<void>;
}

export async function authorizeAgentRun(request: AgentRunRequest): Promise<AgentRun> {
	await assertChatModeMatches(request.body);
	const authorizedRequest = { ...request, projectId: await resolveProjectId(request) };
	return isOpenProject(authorizedRequest.projectId)
		? authorizeExampleAgentRun(authorizedRequest)
		: authorizeMemberAgentRun(authorizedRequest);
}

export function getChatModeMismatchError(requestIsOnboarding: boolean, chatIsOnboarding: boolean): string | null {
	if (requestIsOnboarding === chatIsOnboarding) {
		return null;
	}
	return requestIsOnboarding
		? 'Regular conversations cannot be continued through onboarding'
		: 'Onboarding conversations must be continued through onboarding';
}

async function assertChatModeMatches(body: AgentRequest): Promise<void> {
	if (!body.chatId) {
		return;
	}
	const error = getChatModeMismatchError(body.mode === 'onboarding', await chatQueries.isOnboardingChat(body.chatId));
	if (error) {
		throw new HandlerError('FORBIDDEN', error);
	}
}

async function resolveProjectId({ userId, currentProject, body }: AgentRunRequest): Promise<string> {
	if (body.chatId) {
		const chatProjectId = await chatQueries.getChatProjectId(body.chatId);
		if (!chatProjectId) {
			throw new HandlerError('NOT_FOUND', `Chat with id ${body.chatId} not found.`);
		}
		return chatProjectId;
	}
	if (body.mode === 'default' && currentProject) {
		return currentProject.id;
	}
	const project = await getExampleProjectForNewChat(userId, body.mode);
	if (!project) {
		throw new HandlerError('BAD_REQUEST', noProjectMessage());
	}
	return project.id;
}

async function authorizeMemberAgentRun({ userId, body, projectId }: AuthorizedAgentRunRequest): Promise<AgentRun> {
	if (body.mode !== 'default') {
		throw new HandlerError('FORBIDDEN', `Invalid ${body.mode} conversation`);
	}
	const userRole = await projectQueries.getUserRoleInProject(projectId, userId);
	if (!userRole || userRole === 'viewer') {
		throw new HandlerError('FORBIDDEN', 'Viewers cannot send messages');
	}
	await assertProjectCloudBillingAccess(projectId, userId);
	return {
		projectId,
		profile: await resolveMemberAgentProfile({ userId, body, projectId }, userRole),
		model: body.model,
		unbilledManagedAiUsage: false,
		userRole,
		seatVerified: true,
	};
}

async function resolveMemberAgentProfile(
	{ userId, body, projectId }: Omit<AuthorizedAgentRunRequest, 'currentProject'>,
	userRole: UserRole,
): Promise<AgentProfile> {
	if (body.automationDraft) {
		const adminMode = body.adminMode === true;
		if ((adminMode || body.automationDraft.adminMode) && !canUseAdminAgent(userRole)) {
			throw new HandlerError('FORBIDDEN', 'Only admins and context admins can use admin mode.');
		}
		if (adminMode) {
			assertAdminModeEnabled();
		}
		const automation = await resolveEditedAutomation({ userId, projectId, chatId: body.chatId });
		return automationEditorAgent({
			draft: body.automationDraft,
			adminMode,
			automation,
			canUseChatFeedback: canRoleReceiveChatFeedback(userRole),
			userRole,
		});
	}
	if (body.contextHub) {
		await assertCanEditContextFromChat(body.chatId, userRole);
		const [editor, shown] = await Promise.all([
			getContextEditor(userId),
			describeShownContextHubPage(body.contextHub.shown, { projectId, userId }),
		]);
		return contextEditorAgent({ editor, shown });
	}
	const automationRunAdminMode = body.chatId
		? await automationQueries.getAutomationRunAdminModeByChatId(body.chatId)
		: null;
	const canUseAdminMode = canUseAdminAgent(userRole);
	if (automationRunAdminMode && !canUseAdminMode) {
		throw new HandlerError('FORBIDDEN', 'Only admins and context admins can continue this automation run.');
	}
	if (!(automationRunAdminMode ?? (body.adminMode && canUseAdminMode))) {
		return analyticsAgent;
	}
	assertAdminModeEnabled();
	return adminAgent;
}

function assertAdminModeEnabled(): void {
	if (!env.ADMIN_MODE_ENABLED) {
		throw new HandlerError('FORBIDDEN', 'Admin mode is turned off on this server. Start a new chat.');
	}
}

async function getContextEditor(userId: string): Promise<{ id: string; name: string; email: string }> {
	const user = await userQueries.getUser({ id: userId });
	if (!user) {
		throw new HandlerError('NOT_FOUND', `User ${userId} not found.`);
	}
	return { id: user.id, name: user.name, email: user.email };
}
