import { LlmSelectedModel } from '@nao/shared/types';
import { readUIMessageStream, UIMessage } from 'ai';

import { contextRecommendationsAgent } from '../agents/profiles/context-recommendations';
import { ContextFixCollector, createContextFixCollector } from '../agents/tools/propose-context-fix';
import { createQueryAppDbTool } from '../agents/tools/query-app-db';
import { createRecommendationCollector } from '../agents/tools/record-recommendation';
import { renderContextRecommendationsPrompt, renderContextRecommendationsSystemPrompt } from '../components/ai';
import {
	DBContextRecommendation,
	DBContextRecommendationConfig,
	DBContextRecommendationRun,
	NewContextRecommendation,
} from '../db/abstractSchema';
import { db, type DBExecutor } from '../db/db';
import * as chatQueries from '../queries/chat.queries';
import * as crQueries from '../queries/context-recommendation.queries';
import * as projectQueries from '../queries/project.queries';
import type { UIMessage as ChatUIMessage } from '../types/chat';
import { DEFAULT_MAX_AUTO_PRS_PER_RUN, RecommendationInsight } from '../types/context-recommendation';
import { resolveDefaultModelSelection } from '../utils/llm';
import { describeError, logger } from '../utils/logger';
import { readProjectContext } from '../utils/nao-config';
import { type AgentManager, agentService } from './agent';
import { triggerRecommendationRunAutomations } from './automation-event-triggers.service';
import { autoCreateRecommendationPullRequests, resolveRecommendationRepo } from './context-pr.service';
import { ensureFeedbackCoverage, normalizeFeedbackLinks } from './context-recommendations.feedback-coverage';
import { flagExpensiveContextFiles } from './context-recommendations.file-costs';
import {
	collectTriggerChatIds,
	collectTriggerTargetIds,
	ExistingRecommendation,
	fingerprintFor,
	ProposedFinding,
	reconcile,
	ReconcileAction,
	repairTriggerRefs,
} from './context-recommendations.reconcile';
import { resolveUserBackgroundModelSelection } from './user-group-llm-access.service';

const IMPACT_FLOOR = 5;

export async function startContextRecommendations(
	projectId: string,
	options?: {
		billingAccessVerifiedProjectId?: string;
		trigger?: 'schedule' | 'manual';
		triggeredByUserId?: string;
		period?: { start?: Date; end?: Date };
	},
): Promise<(() => Promise<void>) | null> {
	const period = options?.period;
	const periodEnd = period?.end ?? new Date();
	const periodStart = period?.start ?? (await crQueries.getAnalysisPeriod(projectId, periodEnd)).start;

	const userId = options?.triggeredByUserId ?? (await crQueries.getFirstProjectAdminUserId(projectId));
	const config = await crQueries.getConfig(projectId);
	const configuredModel = await resolveDefaultModelSelection(projectId, 'context_recommendation');
	const model = await resolveUserBackgroundModelSelection(projectId, userId, configuredModel);

	const run = await crQueries.tryCreateRun({
		projectId,
		trigger: options?.trigger ?? 'schedule',
		windowStart: periodStart,
		windowEnd: periodEnd,
		llmProvider: model.provider,
		llmModelId: model.modelId,
		llmConfigId: model.llmConfigId,
	});
	if (!run) {
		return null;
	}

	return () =>
		executeContextRecommendations({
			projectId,
			userId,
			run,
			periodStart,
			periodEnd,
			config,
			model,
			billingAccessVerifiedProjectId: options?.billingAccessVerifiedProjectId,
		});
}

async function executeContextRecommendations({
	projectId,
	userId,
	run,
	periodStart,
	periodEnd,
	config,
	model,
	billingAccessVerifiedProjectId,
}: {
	projectId: string;
	userId: string;
	run: DBContextRecommendationRun;
	periodStart: Date;
	periodEnd: Date;
	config: DBContextRecommendationConfig | null;
	model: LlmSelectedModel;
	billingAccessVerifiedProjectId?: string;
}): Promise<void> {
	let publicationFailureRecorded = false;
	try {
		if (!(await isRunActive(run))) {
			return;
		}
		const project = await projectQueries.getProjectById(projectId);
		const projectContext = project?.path ? readProjectContext(project.path) : undefined;
		const linkedRepos = projectContext?.repos ?? [];
		const templates = projectContext?.templates;
		const contextPresence = projectContext?.presence;
		const contextRepo = await resolveRecommendationRepo(projectId);
		const proposeFixes = !!project?.path && (!!contextRepo || linkedRepos.some((repo) => repo.repoFullName));
		const fixCollector = proposeFixes
			? createContextFixCollector(project!.path!, linkedRepos, { allowContextEdits: !!contextRepo })
			: null;

		const existing = await crQueries.getReconcilableRecommendations(projectId);
		const dismissedFingerprints = await crQueries.getDismissedFingerprints(projectId);
		const totals = await crQueries.getWindowTotals(projectId, periodStart, periodEnd);
		const fileReadCosts = flagExpensiveContextFiles(
			await crQueries.getContextFileReadCosts(projectId, periodStart, periodEnd),
		);

		const [chat] = await chatQueries.createChat(
			{ title: 'Context recommendations run', userId, projectId },
			{
				text: renderContextRecommendationsPrompt({
					windowStart: periodStart,
					windowEnd: periodEnd,
					existing,
					fileReadCosts,
					proposeFixes,
					linkedRepos,
					templates,
					contextPresence,
					contextRepoConnected: !!contextRepo,
				}),
				source: 'contextRecommendations',
			},
		);
		if (!(await crQueries.setRunChat(run.id, chat.id))) {
			await chatQueries.deleteChat(chat.id);
			return;
		}

		const [uiChat] = await chatQueries.getChat(chat.id);
		if (!uiChat) {
			throw new Error(`Failed to load run chat ${chat.id}`);
		}

		const collector = createRecommendationCollector();
		const systemPrompt = renderContextRecommendationsSystemPrompt({
			proposeFixes,
			linkedRepos,
			templates,
			contextPresence,
			contextRepoConnected: !!contextRepo,
			customInstructions: config?.customSystemPromptInstructions ?? undefined,
		});
		const recommendationTools = {
			query_app_db: createQueryAppDbTool(projectId),
			record_recommendation: collector.recordTool,
			resolve_recommendation: collector.resolveTool,
			...(fixCollector && {
				edit_file: fixCollector.editTool,
				propose_manual_fix: fixCollector.manualFixTool,
			}),
		};
		if (!(await isRunActive(run))) {
			return;
		}
		const agent = await agentService.create(
			{ ...uiChat, id: chat.id, projectId, userId },
			model,
			contextRecommendationsAgent(systemPrompt, recommendationTools),
			{ billingAccessVerifiedProjectId },
		);
		if (!(await isRunActive(run))) {
			await agentService.dispose(chat.id);
			return;
		}

		await drainAgentStream(agent, uiChat.messages ?? []);

		const recorded = await repairRecommendationTriggerRefs(projectId, collector.recorded);

		const actions = reconcile({
			existing: existing.map(toExistingRec),
			recorded,
			resolvedFingerprints: collector.resolvedFingerprints,
			dismissedFingerprints,
			totals,
			impactFloor: IMPACT_FLOOR,
		});

		const publish = async () => {
			if (!(await isRunActive(run))) {
				return false;
			}
			const tokens = await crQueries.getChatTokenTotals(chat.id);
			await db.transaction(async (tx) => {
				await applyActions({ projectId, runId: run.id, model, actions, existing, fixCollector }, tx);
			});

			await ensureFeedbackCoverage(projectId, run.id, model, {
				existing: existing.map(toExistingRec),
				dismissedFingerprints,
				userId,
			});

			await normalizeFeedbackLinks(projectId);

			// YOLO mode: open PRs for the top recommendations before the run is marked
			// completed, so the UI refresh at completion already shows them as applied.
			if (proposeFixes && config?.autoCreatePrs) {
				await autoCreateRecommendationPullRequests(
					projectId,
					userId,
					config.maxAutoPrsPerRun ?? DEFAULT_MAX_AUTO_PRS_PER_RUN,
				);
			}

			return crQueries.completeRun(run.id, {
				...tokens,
				llmProvider: model.provider,
				llmModelId: model.modelId,
				llmConfigId: model.llmConfigId,
			});
		};
		const completed = await crQueries.withRecommendationRunLock(projectId, run.id, () =>
			publish().catch(async (err) => {
				publicationFailureRecorded = await crQueries.failRun(run.id, describeError(err));
				throw err;
			}),
		);
		if (completed) {
			await triggerRecommendationRunAutomations(projectId, run.id, countResolved(actions));
		}
	} catch (err) {
		const message = describeError(err);
		if (!publicationFailureRecorded && !(await crQueries.failRun(run.id, message))) {
			return;
		}
		logger.error(`Context recommendations run failed: ${message}`, { source: 'agent' });
		await triggerRecommendationRunAutomations(projectId, run.id, 0);
		throw err;
	}
}

async function isRunActive(run: DBContextRecommendationRun): Promise<boolean> {
	return (await crQueries.getRunById(run.projectId, run.id))?.status === 'running';
}

/**
 * The agent persists its own messages and tools mutate the collector by reference.
 * A failure rethrows the provider's own error so the scheduler can tell whether a retry may help.
 */
async function drainAgentStream(agent: AgentManager, messages: ChatUIMessage[]): Promise<void> {
	try {
		for await (const message of readUIMessageStream<UIMessage>({
			stream: agent.stream(messages, {}),
			terminateOnError: true,
		})) {
			void message;
		}
	} catch (err) {
		throw agent.streamError ?? err;
	}
}

export async function repairRecommendationTriggerRefs<T extends { insights: RecommendationInsight[] }>(
	projectId: string,
	items: T[],
): Promise<T[]> {
	const targetIds = collectTriggerTargetIds(items);
	const chatIds = collectTriggerChatIds(items);
	if (targetIds.length === 0 && chatIds.length === 0) {
		return items;
	}
	const [resolvedByTarget, validChatIds] = await Promise.all([
		crQueries.resolveTriggerTargetChatIds(projectId, targetIds),
		crQueries.filterExistingProjectChatIds(projectId, chatIds),
	]);
	return repairTriggerRefs(items, resolvedByTarget, validChatIds);
}

/** Resolves the fix persisted with a proposed finding. */
function resolveFix(
	collector: ContextFixCollector | null,
	finding: ProposedFinding,
): Partial<NewContextRecommendation> {
	const fix = collector?.getFix(fingerprintFor(finding.suggestedFile, finding.subjectKey));
	if (!fix) {
		return manualFixFallback(finding);
	}
	return {
		fixKind: fix.fixKind,
		proposedEdits: fix.proposedEdits,
		fixGuidance: fix.fixGuidance,
		fixPrompt: fix.fixPrompt,
	};
}

/** Turns a finding's diagnosis into a ready-to-apply manual fix when the agent left no concrete one. */
function manualFixFallback(finding: ProposedFinding): Partial<NewContextRecommendation> {
	const guidance = finding.rootCause
		? `${finding.suggestedAction}\n\nWhy: ${finding.rootCause}`
		: finding.suggestedAction;
	const prompt = [
		`Update the nao project context file \`${finding.suggestedFile}\` to fix the following issue.`,
		'',
		`Problem: ${finding.rootCause || finding.summary}`,
		'',
		`Required change: ${finding.suggestedAction}`,
	].join('\n');
	return { fixKind: 'manual', proposedEdits: null, fixGuidance: guidance, fixPrompt: prompt };
}

function toExistingRec(r: DBContextRecommendation): ExistingRecommendation {
	return {
		id: r.id,
		fingerprint: r.fingerprint,
		status: r.status,
		occurrenceCount: r.occurrenceCount,
	};
}

function countResolved(actions: ReconcileAction[]): number {
	return actions.filter((action) => action.kind === 'resolve').length;
}

async function applyActions(
	args: {
		projectId: string;
		runId: string;
		model: LlmSelectedModel;
		actions: ReconcileAction[];
		existing: DBContextRecommendation[];
		fixCollector: ContextFixCollector | null;
	},
	executor: DBExecutor,
): Promise<void> {
	const byId = new Map(args.existing.map((r) => [r.id, r]));
	for (const action of args.actions) {
		if (action.kind === 'insert') {
			const rec = await crQueries.insertRecommendation(
				{
					projectId: args.projectId,
					fingerprint: action.fingerprint,
					suggestedFile: action.finding.suggestedFile,
					subjectKey: action.finding.subjectKey,
					...upsertFields(action, args),
				},
				executor,
			);
			await crQueries.linkFeedbackToRecommendation(args.projectId, rec.id, action.feedbackMessageIds, executor);
		} else if (action.kind === 'update') {
			const prev = byId.get(action.id);
			const patch: Partial<NewContextRecommendation> = {
				...upsertFields(action, args),
				occurrenceCount: (prev?.occurrenceCount ?? 1) + 1,
			};
			if (action.reopen) {
				patch.status = 'open';
			}
			await crQueries.updateRecommendation(action.id, patch, executor);
			await crQueries.linkFeedbackToRecommendation(
				args.projectId,
				action.id,
				action.feedbackMessageIds,
				executor,
			);
		} else if (action.kind === 'resolve') {
			await crQueries.updateRecommendation(
				action.id,
				{ status: 'applied', statusChangedAt: new Date() },
				executor,
			);
		}
	}
}

/** Fields written identically whether a finding is inserted or updated. */
function upsertFields(
	action: Extract<ReconcileAction, { kind: 'insert' | 'update' }>,
	args: { runId: string; model: LlmSelectedModel; fixCollector: ContextFixCollector | null },
) {
	return {
		runId: args.runId,
		category: action.finding.category,
		rootCause: action.finding.rootCause,
		rootCauseKind: action.finding.rootCauseKind ?? null,
		fixTarget: action.finding.fixTarget ?? null,
		impactScore: action.impactScore,
		impact: action.impact,
		insights: action.finding.insights,
		title: action.finding.title,
		summary: action.finding.summary,
		suggestedAction: action.finding.suggestedAction,
		...resolveFix(args.fixCollector, action.finding),
		llmProvider: args.model.provider,
		llmModelId: args.model.modelId,
	};
}
