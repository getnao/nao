import { documentMediaType, type ImageUploadData } from '@nao/shared/attachments';
import type { UserRole } from '@nao/shared/types';
import { Effect } from 'effect';

import type { AgentProfile } from '../agents/profiles/types';
import type { DBProject } from '../db/abstractSchema';
import * as chatQueries from '../queries/chat.queries';
import * as imageQueries from '../queries/image.queries';
import * as projectQueries from '../queries/project.queries';
import { type AgentManager, agentService } from '../services/agent';
import { recordWebConversationStarted } from '../services/github-star-prompt.service';
import { mcpService } from '../services/mcp';
import { skillService } from '../services/skill';
import type { StorageScope } from '../services/storage';
import { statUserFile } from '../services/storage/user-files';
import { AgentRequest, AgentRequestUserMessage, MessageSource, UIMessagePart } from '../types/chat';
import { createChatTitle } from '../utils/ai';
import { fromPromise, runInBackground } from '../utils/effect-runtime';
import { HandlerError } from '../utils/error';
import { buildImageUrl } from '../utils/image';
import { logger } from '../utils/logger';
import { isStoragePath, toStorageRelativePath, toStorageVirtualPath } from '../utils/tools';

interface HandleAgentMessageInput extends Omit<AgentRequest, 'mode' | 'adminMode'> {
	profile: AgentProfile;
	userId: string;
	projectId: string;
	project?: DBProject | null;
	userRole?: UserRole | null;
	seatVerified?: boolean;
	billingAccessVerifiedProjectId?: string;
	domainHost: string | undefined;
	unbilledManagedAiUsage?: boolean;
	onUserMessageSaved?: (chatId: string) => void;
}

interface HandleAgentMessageResult {
	chatId: string;
	isNewChat: boolean;
	modelId: string;
	stream: ReadableStream;
	agent: AgentManager;
}

interface PersistUserMessageInput {
	userId: string;
	projectId: string;
	message: AgentRequestUserMessage;
	chatId?: string;
	messageToEditId?: string;
	source: MessageSource;
}

export const handleAgentRoute = async (opts: HandleAgentMessageInput): Promise<HandleAgentMessageResult> => {
	const {
		userId,
		message,
		messageToEditId,
		model,
		mentions,
		projectId,
		profile,
		billingAccessVerifiedProjectId,
		unbilledManagedAiUsage,
		userRole,
		seatVerified,
	} = opts;

	const project =
		opts.project?.id === projectId
			? opts.project
			: await projectQueries.getProjectById(projectId).catch(() => null);
	const resolvedModel = await agentService.assertRunAvailable(projectId, model, userId, unbilledManagedAiUsage, {
		project,
	});

	const { chat, chatId, isNewChat, newMessageId } = await persistUserMessage({
		userId,
		projectId,
		message,
		chatId: opts.chatId,
		messageToEditId,
		source: profile.source,
	});
	opts.onUserMessageSaved?.(chatId);

	if (isNewChat && profile.source === 'web') {
		runInBackground(
			fromPromise(() => recordWebConversationStarted(userId)).pipe(
				Effect.catch((error) => Effect.sync(() => logRecordingFailure(error, projectId))),
			),
		);
	}

	await Promise.all([
		mcpService.initializeMcpState(projectId, project?.path),
		skillService.initializeSkills(projectId, project?.path),
	]);

	const agent = await agentService.create({ ...chat, userId, projectId }, resolvedModel, profile, {
		billingAccessVerifiedProjectId,
		isBudgetChecked: true,
		unbilledManagedAiUsage,
		project,
		resolvedModel,
		seatVerified,
		userRole,
	});

	const isForkedFirstMessage =
		!isNewChat && !!chat.forkMetadata && chat.messages.filter((m) => m.role === 'user' && !m.isForked).length === 1;

	const shouldEmitNewChat = isNewChat || isForkedFirstMessage;

	const stream = agent.stream(chat.messages, {
		mentions,
		timezone: opts.timezone,
		storyFilters: opts.storyFilters,
		events: {
			newChat: shouldEmitNewChat
				? {
						id: chatId,
						projectId,
						title: chat.title,
						isStarred: chat.isStarred,
						createdAt: chat.createdAt,
						updatedAt: chat.updatedAt,
					}
				: undefined,
			newUserMessage: { newId: newMessageId },
		},
		tracking: { isNewChat, domainHost: opts.domainHost },
	});

	return {
		chatId,
		isNewChat,
		modelId: agent.getModelId(),
		stream,
		agent,
	};
};

async function persistUserMessage({
	userId,
	projectId,
	message,
	chatId,
	messageToEditId,
	source,
}: PersistUserMessageInput) {
	const scope: StorageScope = { projectId, userId };
	const isNewChat = !chatId;
	let newMessageId: string;
	if (!chatId) {
		const attachmentParts = await buildAttachmentParts(message, scope);
		const [createdChat, createdMessage] = await createChat(userId, projectId, message, attachmentParts, source);
		chatId = createdChat.id;
		newMessageId = createdMessage.id;
	} else {
		const result = await insertOrSupersedeMessage({
			userId,
			chatId,
			message,
			messageToEditId,
			source,
			scope,
		});
		newMessageId = result.messageId;
	}
	const [chat] = await chatQueries.getChat(chatId, { queryResultPreviews: true });
	if (!chat) {
		throw new HandlerError('NOT_FOUND', `Chat with id ${chatId} not found.`);
	}
	return { chat, chatId, isNewChat, newMessageId };
}

/**
 * Both kinds of attachment become a `file` part, but they get there differently: an image
 * is stored in the database so it can be inlined for the model, while a document was
 * already uploaded to permanent storage and is only referenced by its path.
 */
async function buildAttachmentParts(message: AgentRequestUserMessage, scope: StorageScope): Promise<UIMessagePart[]> {
	const [imageParts, documentParts] = await Promise.all([
		buildImageParts(message.images),
		buildDocumentParts(message.documents, scope),
	]);

	return [...imageParts, ...documentParts];
}

async function buildImageParts(images: ImageUploadData[] | undefined): Promise<UIMessagePart[]> {
	if (!images?.length) {
		return [];
	}

	const savedImages = await imageQueries.saveImages(images);
	return savedImages.map(({ id, mediaType }) => ({
		type: 'file' as const,
		mediaType,
		url: buildImageUrl(id),
	}));
}

async function buildDocumentParts(virtualPaths: string[] | undefined, scope: StorageScope): Promise<UIMessagePart[]> {
	if (!virtualPaths?.length) {
		return [];
	}

	return Promise.all(virtualPaths.map((virtualPath) => buildDocumentPart(virtualPath, scope)));
}

async function buildDocumentPart(virtualPath: string, scope: StorageScope): Promise<UIMessagePart> {
	let relativePath = '';
	try {
		relativePath = isStoragePath(virtualPath) ? toStorageRelativePath(virtualPath) : '';
	} catch {
		throw new HandlerError('BAD_REQUEST', `Invalid attached file path: ${virtualPath}`);
	}
	const stored = relativePath ? await statUserFile(scope, relativePath) : null;
	if (!stored) {
		throw new HandlerError('BAD_REQUEST', `Attached file not found: ${virtualPath}`);
	}

	const filename = relativePath.split('/').pop()!;
	return {
		type: 'file' as const,
		mediaType: documentMediaType(filename) ?? 'application/octet-stream',
		filename,
		url: toStorageVirtualPath(relativePath),
	};
}

const createChat = async (
	userId: string,
	projectId: string,
	message: AgentRequestUserMessage,
	attachmentParts: UIMessagePart[],
	source: MessageSource,
) => {
	const title = createChatTitle(message);
	return await chatQueries.createChat(
		{ title, userId, projectId },
		{ text: message.text, citations: message.citations, source },
		attachmentParts,
	);
};

/** Insert a message into a chat or supersede an existing message when it is edited. */
const insertOrSupersedeMessage = async (opts: {
	userId: string;
	chatId: string;
	message: AgentRequestUserMessage;
	messageToEditId?: string;
	source: MessageSource;
	scope: StorageScope;
}) => {
	const { userId, chatId, message, messageToEditId, source, scope } = opts;
	const ownerId = await chatQueries.getChatOwnerId(chatId);
	if (!ownerId) {
		throw new HandlerError('NOT_FOUND', `Chat with id ${chatId} not found.`);
	}
	if (ownerId !== userId) {
		throw new HandlerError('FORBIDDEN', 'You are not authorized to access this chat.');
	}

	const attachmentParts = await buildAttachmentParts(message, scope);

	let versionGroupId: string | undefined;
	if (messageToEditId) {
		versionGroupId = await chatQueries.resolveVersionGroupIdForEdit(chatId, messageToEditId);
		await chatQueries.supersedeMessagesFrom(chatId, messageToEditId);
	}
	return chatQueries.upsertMessage({
		role: 'user',
		parts: [{ type: 'text', text: message.text }, ...attachmentParts],
		chatId,
		senderUserId: userId,
		source,
		citations: message.citations,
		versionGroupId,
	});
};

function logRecordingFailure(error: unknown, projectId: string) {
	const message = error instanceof Error ? error.message : String(error);
	logger.error(`Failed to record a web conversation for the GitHub star prompt: ${message}`, {
		source: 'system',
		projectId,
	});
}
