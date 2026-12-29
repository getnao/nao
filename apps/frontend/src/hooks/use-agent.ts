import { Chat as Agent, useChat } from '@ai-sdk/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { DefaultChatTransport } from 'ai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChatId } from './use-chat-id';
import { useLocalStorage } from './use-local-storage';
import { usePrevRef } from './use-prev';
import { reuseUnchangedMessages } from './use-visible-messages';
import { useMemoObject } from './useMemoObject';
import type { UseChatHelpers } from '@ai-sdk/react';
import type { UIMessage } from '@nao/backend/chat';
import type { ImageUploadData } from '@nao/shared/attachments';
import type { CitationData, LlmSelectedModel } from '@nao/shared/types';
import type { DocumentAttachment } from '@/lib/attachments';
import type { QueuedMessage } from '@/types/chat-message-queue';
import type { FileUIPart, InferUIMessageChunk } from 'ai';
import type { MentionOption, SelectedMention } from 'prompt-mentions';

import { getProjectRequestHeaders } from '@/lib/active-project';
import {
	checkIsAgentRunning,
	extractDocumentPathsFromMessage,
	extractImagesFromMessage,
	getLastUserMessageIdx,
	getMessageDocuments,
	getMessageImages,
	getMessageText,
	getTextFromUserMessageOrThrow,
	NEW_CHAT_ID,
	parseBudgetError,
	parseChatAllowanceExhaustedError,
	parseManagedCreditsError,
	resolveImagesFromMessage,
	usesChatAllowance,
} from '@/lib/ai';
import { useSession } from '@/lib/auth-client';
import { createLocalStorage } from '@/lib/local-storage';
import { fetchHeldOnPageUnload } from '@/lib/page-unload';
import { trpc } from '@/main';
import { useChatQuery, useSetChat } from '@/queries/use-chat-query';
import { agentService } from '@/services/agents';
import { chatActivityStore } from '@/stores/chat-activity';
import { cancellingMessageIdStore } from '@/stores/chat-cancelling-message';
import { editedMessageIdStore } from '@/stores/chat-edited-message';
import { chatInputRestoreStore } from '@/stores/chat-input-restore';
import { canSteer, messageQueueStore } from '@/stores/chat-message-queue';

export type AgentMode = 'default' | 'onboarding' | 'example';

/** Extra fields of every request the agent sends, read when the message is sent. */
export type AgentRequestBodyGetter = () => Record<string, unknown>;

export interface AgentHelpers {
	chatId: string | undefined;
	mode: AgentMode;
	setMessages: UseChatHelpers<UIMessage>['setMessages'];
	queueOrSendMessage: (args: SendMessageArgs) => Promise<void>;
	editMessage: (
		args: { messageId: string; text: string } & Pick<SendMessageArgs, 'images' | 'documents' | 'citations'>,
	) => Promise<void | UIMessage>;
	resendMessage: (args: { messageId: string }) => Promise<void | UIMessage>;
	switchMessageVersion: (args: { messageId: string }) => Promise<void>;
	submitQueuedMessageNow: (messageId: string) => Promise<void>;
	steerQueuedMessage: (messageId: string) => Promise<void>;
	status: UseChatHelpers<UIMessage>['status'];
	isRunning: boolean;
	/** The chat reconnects to an answer the server is still writing, and has not received any of it yet. */
	isCatchingUp: boolean;
	isLoadingMessages: boolean;
	cancelAgent: () => Promise<void>;
	error: Error | undefined;
	clearError: UseChatHelpers<UIMessage>['clearError'];
	/** The model the next message will run on: the user's pick, or the admin default when none is pinned. */
	selectedModel: LlmSelectedModel | null;
	usesDefaultModel: boolean;
	/** Pass `null` to follow the admin default. */
	setSelectedModel: (model: LlmSelectedModel | null) => void;
	setMentions: (mentions: MentionOption[]) => void;
	adminMode: boolean;
	setAdminMode: (enabled: boolean) => void;
	isReadonly?: boolean;
}

export interface AgentState extends AgentHelpers {
	messages: UIMessage[];
}

export interface SendMessageArgs {
	text: string;
	images?: ImageUploadData[];
	/** Files already uploaded to permanent storage, so the message only has to name them. */
	documents?: DocumentAttachment[];
	citations?: CitationData[];
	/** While the agent runs, hands the message to it between two steps instead of queuing it. */
	steer?: boolean;
}

/** A message as a chat input hands it over, with the context it mentions. */
export interface SubmittedMessage extends SendMessageArgs {
	mentions: SelectedMention[];
}

/** A model the user picked by hand, with the admin reset that was in effect when they picked it. */
type ModelPin = LlmSelectedModel & { pinsResetAt?: string | null };

export const selectedModelStorage = createLocalStorage<ModelPin>('nao-selected-model');

export const getOnboardingChatIdStorage = (userId: string) =>
	createLocalStorage<string>(`nao-onboarding-chat-id:${userId}`);

const agentCitationStore = new WeakMap<Agent<UIMessage>, CitationData[] | undefined>();
/** Admin mode captured at send time, so an ack-time toggle cannot mislabel the message. */
const agentAdminModeStore = new WeakMap<Agent<UIMessage>, boolean>();

interface AgentSendRefs {
	adminModeRef: { current: boolean };
	modeRef: { current: AgentMode };
	selectedModelRef: { current: LlmSelectedModel | null };
	mentionsRef: { current: MentionOption[] };
	requestBodyRef: { current: AgentRequestBodyGetter | undefined };
}
const agentSendRefsStore = new WeakMap<Agent<UIMessage>, AgentSendRefs>();

export const useAgent = ({
	disableNavigation = false,
	mode = 'default',
	getRequestBody,
	restoreAdminModeFromHistory = true,
}: {
	disableNavigation?: boolean;
	mode?: AgentMode;
	getRequestBody?: AgentRequestBodyGetter;
	restoreAdminModeFromHistory?: boolean;
} = {}): AgentState => {
	const navigate = useNavigate();
	const contextChatId = useChatId();
	const [chatId, setChatId] = useState(contextChatId);
	const [previousContextChatId, setPreviousContextChatId] = useState(contextChatId);
	if (contextChatId !== previousContextChatId) {
		setPreviousContextChatId(contextChatId);
		setChatId(contextChatId);
	}
	const chat = useChatQuery({ chatId });
	const { data: session } = useSession();

	// A null pick means "nao default": no model is sent and the server resolves the admin default.
	const [storedPin, setStoredPin] = useLocalStorage(selectedModelStorage);
	const currentProject = useQuery(trpc.project.getCurrent.queryOptions());
	const hasProject = currentProject.data != null;
	const pinsResetAt = currentProject.data?.pinsResetAt;
	const pinnedModel = useMemo(() => getActivePin(storedPin, pinsResetAt), [storedPin, pinsResetAt]);
	const setSelectedModel = useCallback(
		(model: LlmSelectedModel | null) => setStoredPin(model && { ...model, pinsResetAt: pinsResetAt ?? null }),
		[setStoredPin, pinsResetAt],
	);
	const defaultChatModel = useQuery({
		...trpc.project.getDefaultChatModel.queryOptions(),
		enabled: hasProject,
	});
	const usesDefaultModel = pinnedModel === null;
	const selectedModel = hasProject ? (pinnedModel ?? defaultChatModel.data ?? null) : null;
	const setChat = useSetChat();
	const queryClient = useQueryClient();

	const userIdRef = useRef(session?.user.id);
	userIdRef.current = session?.user.id;
	const chatIdRef = useRef(chatId);
	chatIdRef.current = chatId;
	const selectedModelRef = useRef<LlmSelectedModel | null>(null);
	selectedModelRef.current = hasProject ? pinnedModel : null;
	const modeRef = useRef(mode);
	modeRef.current = mode;
	const mentionsRef = useRef<MentionOption[]>([]);
	const requestBodyRef = useRef(getRequestBody);
	requestBodyRef.current = getRequestBody;
	const [adminMode, setAdminModeState] = useState(false);
	const adminModeRef = useRef(false);
	/** Set to the server id of a chat that was just created, so the upcoming chatId change is treated as the same conversation continuing rather than opening a different chat. */
	const continuationChatIdRef = useRef<string | undefined>(undefined);

	const setMentions = useCallback((mentions: MentionOption[]) => {
		mentionsRef.current = mentions;
	}, []);

	const setAdminMode = useCallback((enabled: boolean) => {
		adminModeRef.current = enabled;
		setAdminModeState(enabled);
	}, []);

	const agentInstance = useMemo(() => {
		let agentId = contextChatId ?? NEW_CHAT_ID;
		const isShared = !disableNavigation || agentId !== NEW_CHAT_ID;

		if (isShared) {
			const existingAgent = agentService.getAgent(agentId);
			if (existingAgent) {
				return existingAgent;
			}
		}

		const handleAgentDataPart = (dataPart: InferUIMessageChunk<UIMessage>, agent: Agent<UIMessage>) => {
			const activeMode = agentSendRefsStore.get(agent)?.modeRef.current ?? modeRef.current;
			if (dataPart.type === 'data-newChat') {
				const newChat = dataPart.data;
				setChatId(newChat.id);
				if (activeMode === 'onboarding' && userIdRef.current) {
					getOnboardingChatIdStorage(userIdRef.current).set(newChat.id);
				}
				if (agentId !== newChat.id) {
					messageQueueStore.moveQueue(agentId, newChat.id);
					if (!disableNavigation) {
						agentService.moveAgent(agentId, newChat.id);
					}
					agentId = newChat.id;
					continuationChatIdRef.current = newChat.id;
					setChat({ chatId: newChat.id }, { ...newChat, messages: [] });
					if (!disableNavigation) {
						navigate({ to: '/$chatId', params: { chatId: newChat.id }, state: { fromMessageSend: true } });
					}
				}
				queryClient.invalidateQueries({ queryKey: [['chat', 'listGrouped']] });
				queryClient.invalidateQueries({ queryKey: [['chat', 'listTasks']] });
				queryClient.invalidateQueries({ queryKey: [['user', 'getGithubStarPrompt']] });
				return;
			}

			if (dataPart.type === 'data-chatTitleUpdate') {
				const { title } = dataPart.data;
				setChat({ chatId: agentId }, (prev) => (prev ? { ...prev, title } : prev));
				queryClient.invalidateQueries({ queryKey: [['chat', 'listGrouped']] });
				queryClient.invalidateQueries({ queryKey: [['chat', 'listTasks']] });
				return;
			}

			if (dataPart.type === 'data-steer') {
				messageQueueStore.remove(agentId, dataPart.data.id);
				return;
			}

			if (dataPart.type === 'data-newUserMessage') {
				const { newId } = dataPart.data;
				const citations = agentCitationStore.get(newAgent);
				agentCitationStore.delete(newAgent);
				const sentInAdminMode = agentAdminModeStore.get(newAgent) ?? false;
				agentAdminModeStore.delete(newAgent);
				const lastUserMessageIndex = getLastUserMessageIdx(agent.messages);
				agent.messages = agent.messages.map((message, idx) =>
					idx === lastUserMessageIndex
						? {
								...message,
								id: newId,
								...(citations && { citations }),
								...(activeMode === 'onboarding'
									? { source: 'onboarding' as const }
									: sentInAdminMode && { source: 'admin' as const }),
							}
						: message,
				);
			}
		};

		let activeRequestProvider: LlmSelectedModel['provider'] | undefined;
		const newAgent = new Agent<UIMessage>({
			transport: new DefaultChatTransport({
				api: '/api/agent',
				fetch: fetchHeldOnPageUnload as typeof fetch,
				prepareReconnectToStreamRequest: () => ({
					api: `/api/agent/${agentId}/stream`,
					headers: getProjectRequestHeaders(),
				}),
				prepareSendMessagesRequest: ({ body, messages }) => {
					const messageToSend = messages.at(-1);
					if (!messageToSend) {
						throw new Error('No message to send.');
					}

					agentsReadingServerStream.add(newAgent);
					const liveRefs = agentSendRefsStore.get(newAgent);
					const activeMentionsRef = liveRefs?.mentionsRef ?? mentionsRef;
					const activeModeRef = liveRefs?.modeRef ?? modeRef;
					const activeSelectedModelRef = liveRefs?.selectedModelRef ?? selectedModelRef;
					const activeAdminModeRef = liveRefs?.adminModeRef ?? adminModeRef;
					const activeRequestBodyRef = liveRefs?.requestBodyRef ?? requestBodyRef;

					const mentions = activeMentionsRef.current;
					activeMentionsRef.current = [];
					const citations = agentCitationStore.get(newAgent);
					const images = extractImagesFromMessage(messageToSend);
					const documents = extractDocumentPathsFromMessage(messageToSend);
					const model =
						activeModeRef.current === 'onboarding'
							? undefined
							: (activeSelectedModelRef.current ?? undefined);
					const adminModeAtSend = activeAdminModeRef.current;
					agentAdminModeStore.set(newAgent, adminModeAtSend);
					activeRequestProvider = model?.provider;
					return {
						headers: getProjectRequestHeaders(),
						body: {
							...body,
							...activeRequestBodyRef.current?.(),
							mode: activeModeRef.current,
							chatId: agentId === NEW_CHAT_ID ? undefined : agentId,
							message: {
								text: getTextFromUserMessageOrThrow(messageToSend),
								images: images.length > 0 ? images : undefined,
								documents: documents.length > 0 ? documents : undefined,
								citations,
							},
							model,
							mentions: mentions.length > 0 ? mentions : undefined,
							timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
							adminMode: adminModeAtSend || undefined,
						},
					};
				},
			}),
			onData: (dataPart) => handleAgentDataPart(dataPart, newAgent),
			onFinish: ({ isAbort, isError, isDisconnect }) => {
				const finishedRequestProvider = activeRequestProvider;
				activeRequestProvider = undefined;
				if (finishedRequestProvider === 'nao') {
					queryClient.invalidateQueries({ queryKey: trpc.account.getManagedCreditStatus.queryKey() });
					queryClient.invalidateQueries({ queryKey: trpc.account.getCreditSummary.queryKey() });
					queryClient.invalidateQueries({ queryKey: trpc.account.listCreditLedger.queryKey() });
					queryClient.invalidateQueries({ queryKey: trpc.account.listManagedAiUsage.queryKey() });
					queryClient.invalidateQueries({
						queryKey: trpc.project.listAvailableTranscribeModels.queryKey(),
					});
				}
				messageQueueStore.unsteer(agentId);
				const canSendNextMessage = !isAbort && !isError && !isDisconnect;
				const next = canSendNextMessage ? messageQueueStore.dequeue(agentId) : undefined;
				if (next) {
					const activeMentionsRef = agentSendRefsStore.get(newAgent)?.mentionsRef ?? mentionsRef;
					activeMentionsRef.current = next.mentions;
					agentCitationStore.set(newAgent, next.citations);
					const files = attachmentsToFileUIParts(next);
					newAgent.sendMessage({ text: next.text, files: files.length > 0 ? files : undefined });
				} else {
					chatActivityStore.setRunning(agentId, false);
					if (agentId !== NEW_CHAT_ID && !isAbort) {
						queryClient.invalidateQueries({ queryKey: trpc.chat.get.queryKey({ chatId: agentId }) });
					}
					if (chatIdRef.current !== agentId) {
						chatActivityStore.setUnread(agentId, true);
						agentService.disposeAgent(agentId);
					}
					releaseUnviewedAgent(agentId, newAgent);
				}
			},
			onError: () => {
				messageQueueStore.clear(agentId);
			},
		});

		if (!isShared) {
			return newAgent;
		}

		return agentService.registerAgent(agentId, newAgent);
	}, [contextChatId, disableNavigation, navigate, setChat, queryClient]);

	agentSendRefsStore.set(agentInstance, { adminModeRef, modeRef, selectedModelRef, mentionsRef, requestBodyRef });
	useSharedAgent(agentInstance, contextChatId);

	const { status, error, clearError, sendMessage, setMessages, messages } = useChat({
		chat: agentInstance,
		experimental_throttle: 50,
	});
	const messagesRef = useRef(messages);
	messagesRef.current = messages;

	const stopAgentMutation = useMutation(trpc.chat.stop.mutationOptions());
	const steerAgentMutation = useMutation(trpc.chat.steer.mutationOptions());
	const cancelAgentMutation = useMutation(trpc.chat.cancel.mutationOptions());
	const switchMessageVersionMutation = useMutation(trpc.chat.switchMessageVersion.mutationOptions());
	const isRunning = checkIsAgentRunning({ status });
	const isRunningRef = useRef(isRunning);
	isRunningRef.current = isRunning;

	const refetchSavedMessages = useCallback(
		async (chatIdToRefetch: string) => {
			const queryKey = trpc.chat.get.queryKey({ chatId: chatIdToRefetch });
			await queryClient.invalidateQueries({ queryKey });
			return queryClient.getQueryData(queryKey)?.messages;
		},
		[queryClient],
	);
	const isCatchingUp = useResumeRunningAnswer({
		agent: agentInstance,
		chatId,
		loadedMessages: chat.data?.messages,
		status,
		refetchSavedMessages,
	});

	useEffect(() => {
		if (chatId) {
			chatActivityStore.setRunning(chatId, isRunning || isCatchingUp);
		}
	}, [chatId, isRunning, isCatchingUp]);

	useEffect(() => {
		if (chatId) {
			chatActivityStore.setUnread(chatId, false);
		}
	}, [chatId]);

	useEffect(() => {
		if (!parseBudgetError(error) && !parseManagedCreditsError(error) && !parseChatAllowanceExhaustedError(error)) {
			return;
		}
		const lastMsg = messages.at(-1);
		if (lastMsg?.role === 'user') {
			const nextMessages = messages.slice(0, -1);
			setMessages(nextMessages);
			if (chatIdRef.current) {
				setChat({ chatId: chatIdRef.current }, (prev) => (prev ? { ...prev, messages: nextMessages } : prev));
			}
		}
	}, [error]); // eslint-disable-line react-hooks/exhaustive-deps

	// Carry admin mode across an admin conversation: enable it for chats whose first or
	// last user message was sent from admin mode, and disable it for normal chats. A
	// freshly created chat keeps its current mode so follow-ups stay in admin mode.
	const syncedAdminChatRef = useRef<string | undefined>(undefined);
	useEffect(() => {
		if (!restoreAdminModeFromHistory) {
			return;
		}
		if (!chatId) {
			syncedAdminChatRef.current = undefined;
			return;
		}
		if (continuationChatIdRef.current === chatId) {
			continuationChatIdRef.current = undefined;
			syncedAdminChatRef.current = chatId;
			return;
		}
		if (chat.isLoading || syncedAdminChatRef.current === chatId) {
			return;
		}
		const settledUserMessages = getSettledUserMessages(messages, isRunning);
		if (settledUserMessages.length === 0) {
			return;
		}
		syncedAdminChatRef.current = chatId;
		const conversationIsAdmin =
			settledUserMessages.at(0)?.source === 'admin' ||
			settledUserMessages.at(-1)?.source === 'admin' ||
			(settledUserMessages.length === 1 &&
				settledUserMessages[0].source === 'automation' &&
				chat.data?.automationRun?.adminMode === true);
		setAdminMode(conversationIsAdmin);
	}, [
		chatId,
		chat.data?.automationRun?.adminMode,
		chat.isLoading,
		messages,
		isRunning,
		restoreAdminModeFromHistory,
		setAdminMode,
	]);

	const stopCurrentGeneration = useCallback(async () => {
		if (!chatId) {
			return;
		}

		agentInstance.stop(); // Stop the agent instance to instantly stop reading the stream
		await stopAgentMutation.mutateAsync({ chatId });
	}, [chatId, agentInstance, stopAgentMutation.mutateAsync]); // eslint-disable-line

	const cancelAgent = useCallback(async () => {
		if (!chatId) {
			return;
		}

		const currentMessages = messagesRef.current;
		const lastUserMessageIndex = getLastUserMessageIdx(currentMessages);
		const lastUserMessage = lastUserMessageIndex !== undefined ? currentMessages[lastUserMessageIndex] : undefined;
		const lastMessage = currentMessages.at(-1);
		const lastAssistantMessage = lastMessage?.role === 'assistant' ? lastMessage : undefined;

		if (lastAssistantMessage) {
			cancellingMessageIdStore.setCancelling(lastAssistantMessage.id);
		}
		agentInstance.stop();

		try {
			const result = await cancelAgentMutation.mutateAsync({ chatId });

			if (result.outcome === 'kept') {
				if (lastUserMessage) {
					editedMessageIdStore.setEditingId(lastUserMessage.id);
				}
				return;
			}

			if (lastUserMessageIndex !== undefined) {
				setMessages(currentMessages.slice(0, lastUserMessageIndex));
			}
			const restorePayload = lastUserMessage
				? {
						text: getMessageText(lastUserMessage),
						images: getMessageImages(lastUserMessage),
						documents: getMessageDocuments(lastUserMessage),
						citations: lastUserMessage.citations,
					}
				: undefined;

			if (result.chatDeleted) {
				queryClient.invalidateQueries({ queryKey: [['chat', 'listGrouped']] });
				await navigate({ to: '/' });
				if (restorePayload) {
					chatInputRestoreStore.set(restorePayload);
				}
			} else if (restorePayload) {
				chatInputRestoreStore.set(restorePayload);
			}
		} finally {
			cancellingMessageIdStore.setCancelling(undefined);
		}
	}, [chatId, agentInstance, cancelAgentMutation.mutateAsync, setMessages, navigate, queryClient]); // eslint-disable-line

	const chatAllowanceExhausted =
		usesChatAllowance(hasProject, mode) && parseChatAllowanceExhaustedError(error) !== null;

	const handleSendMessage = useCallback<UseChatHelpers<UIMessage>['sendMessage']>(
		async (...args) => {
			if (chatAllowanceExhausted) {
				return;
			}
			clearError();
			return sendMessage(...args);
		},
		[sendMessage, clearError, chatAllowanceExhausted],
	);

	/** A steer the server refuses (run ending, or running elsewhere) stays in the queue as a follow-up. */
	const requestSteer = useCallback(
		async ({ id, text }: QueuedMessage) => {
			const targetChatId = chatIdRef.current;
			const { accepted } = targetChatId
				? await steerAgentMutation
						.mutateAsync({ chatId: targetChatId, id, text })
						.catch(() => ({ accepted: false }))
				: { accepted: false };
			if (!accepted) {
				messageQueueStore.unsteer(targetChatId, id);
			}
		},
		[steerAgentMutation.mutateAsync], // eslint-disable-line react-hooks/exhaustive-deps
	);

	const queueOrSendMessage = useCallback(
		async ({ text, images, documents, citations, steer }: SendMessageArgs) => {
			const prompt = text.trim() || defaultAttachmentPrompt({ images, documents });
			if (!prompt) {
				return;
			}

			if (!isRunningRef.current) {
				agentCitationStore.set(agentInstance, citations);
				const files = attachmentsToFileUIParts({ images, documents });
				return handleSendMessage({ text: prompt, files: files.length > 0 ? files : undefined });
			}

			const mentions = [...mentionsRef.current];
			mentionsRef.current = [];

			const message = { text: prompt, mentions, images, documents, citations };
			const queuedMessage = messageQueueStore.enqueue(chatIdRef.current, {
				...message,
				steer: steer && canSteer(message),
			});
			if (queuedMessage?.steer) {
				await requestSteer(queuedMessage);
			}
		},
		[handleSendMessage, agentInstance, requestSteer],
	);

	const steerQueuedMessage = useCallback(
		async (messageId: string) => {
			const steeredMessage = messageQueueStore.steer(chatIdRef.current, messageId);
			if (steeredMessage) {
				await requestSteer(steeredMessage);
			}
		},
		[requestSteer],
	);

	const submitQueuedMessageNow = useCallback(
		async (messageId: string) => {
			messageQueueStore.promoteToFront(chatIdRef.current, messageId);
			await stopCurrentGeneration();
			const next = messageQueueStore.dequeue(chatIdRef.current ?? NEW_CHAT_ID);
			if (next) {
				mentionsRef.current = next.mentions;
				agentCitationStore.set(agentInstance, next.citations);
				const files = attachmentsToFileUIParts(next);
				await handleSendMessage({ text: next.text, files: files.length > 0 ? files : undefined });
			}
		},
		[stopCurrentGeneration, handleSendMessage, agentInstance],
	);

	const editMessage = useCallback(
		async ({
			messageId,
			text,
			images: newImages,
			documents: newDocuments,
			citations,
		}: { messageId: string; text: string } & Pick<SendMessageArgs, 'images' | 'documents' | 'citations'>) => {
			if (isRunningRef.current || chatAllowanceExhausted) {
				return;
			}

			const currentMessages = messagesRef.current;
			const messageIndex = currentMessages.findIndex((message) => message.id === messageId);
			if (messageIndex === -1) {
				return;
			}

			const original = currentMessages[messageIndex];
			const originalImages = await resolveImagesFromMessage(original);
			const images = [...originalImages, ...(newImages ?? [])];
			const documents = [...getMessageDocuments(original), ...(newDocuments ?? [])];
			const prompt = text.trim() || defaultAttachmentPrompt({ images, documents });
			if (!prompt) {
				return;
			}

			agentCitationStore.set(agentInstance, citations);
			setMessages(currentMessages.slice(0, messageIndex));
			const files = attachmentsToFileUIParts({ images, documents });
			return handleSendMessage(
				{ text: prompt, files: files.length > 0 ? files : undefined },
				{ body: { messageToEditId: messageId } },
			);
		},
		[setMessages, chatAllowanceExhausted, handleSendMessage, agentInstance],
	);

	const resendMessage = useCallback(
		async ({ messageId }: { messageId: string }) => {
			if (isRunningRef.current || chatAllowanceExhausted) {
				return;
			}

			const currentMessages = messagesRef.current;
			const messageIndex = currentMessages.findIndex((message) => message.id === messageId);
			if (messageIndex === -1) {
				return;
			}

			const original = currentMessages[messageIndex];
			const images = await resolveImagesFromMessage(original);
			const documents = getMessageDocuments(original);
			const text = getMessageText(original).trim() || defaultAttachmentPrompt({ images, documents });
			if (!text) {
				return;
			}

			agentCitationStore.set(agentInstance, original.citations);
			setMessages(currentMessages.slice(0, messageIndex));
			const files = attachmentsToFileUIParts({ images, documents });
			return handleSendMessage(
				{ text, files: files.length > 0 ? files : undefined },
				{ body: { messageToEditId: messageId } },
			);
		},
		[setMessages, chatAllowanceExhausted, handleSendMessage, agentInstance],
	);

	const switchMessageVersion = useCallback(
		async ({ messageId }: { messageId: string }) => {
			const targetChatId = chatIdRef.current;
			if (!targetChatId || isRunningRef.current) {
				return;
			}

			await switchMessageVersionMutation.mutateAsync({ chatId: targetChatId, messageId });
			await queryClient.invalidateQueries({ queryKey: trpc.chat.get.queryKey({ chatId: targetChatId }) });
		},
		[switchMessageVersionMutation.mutateAsync, queryClient], // eslint-disable-line
	);

	return useMemoObject({
		chatId,
		mode,
		messages,
		setMessages,
		queueOrSendMessage,
		editMessage,
		resendMessage,
		switchMessageVersion,
		submitQueuedMessageNow,
		steerQueuedMessage,
		status,
		isRunning,
		isCatchingUp,
		isLoadingMessages: chat.isLoading,
		cancelAgent,
		error,
		clearError,
		selectedModel,
		usesDefaultModel,
		setSelectedModel,
		setMentions,
		adminMode,
		setAdminMode,
	});
};

/** Sync the messages between the useChat hook and the query client. */
export const useSyncMessages = ({ agent }: { agent: AgentState }) => {
	const contextChatId = useChatId();
	const chatId = agent.mode === 'onboarding' ? agent.chatId : contextChatId;
	const chat = useChatQuery({ chatId });
	const setChat = useSetChat();
	const agentMessagesRef = useRef(agent.messages);
	agentMessagesRef.current = agent.messages;

	useEffect(() => {
		if (chat.data?.messages && !agent.isRunning && chat.data.messages !== agentMessagesRef.current) {
			const reconciled = reuseUnchangedMessages(agentMessagesRef.current, chat.data.messages);
			if (reconciled !== agentMessagesRef.current) {
				agent.setMessages(reconciled);
			}
		}
	}, [chat.data?.messages]); // eslint-disable-line react-hooks/exhaustive-deps

	const chatDataRef = useRef(chat.data);
	chatDataRef.current = chat.data;

	const previousRunRef = useRef({ chatId, isRunning: false });
	useEffect(() => {
		const previousRun = previousRunRef.current;
		previousRunRef.current = { chatId, isRunning: agent.isRunning };

		const runEnded = previousRun.isRunning && !agent.isRunning;
		if (runEnded && previousRun.chatId === chatId) {
			const base = chatDataRef.current;
			setChat({ chatId }, (prev) => {
				const src = prev ?? base;
				return src ? { ...src, messages: agentMessagesRef.current } : prev;
			});
		}
	}, [agent.isRunning, setChat, chatId]);

	const committedRunRef = useRef({ chatId, messages: agent.messages, isRunning: agent.isRunning });
	useEffect(() => {
		committedRunRef.current = { chatId, messages: agent.messages, isRunning: agent.isRunning };
	});

	/** Saves a run's messages when its chat stops showing mid-run, so showing it again does not start from stale messages. */
	useEffect(() => {
		return () => {
			const { chatId: runChatId, messages, isRunning } = committedRunRef.current;
			if (runChatId && isRunning) {
				setChat({ chatId: runChatId }, (prev) => (prev ? { ...prev, messages } : prev));
			}
		};
	}, [chatId, setChat]);
};

/** How many mounted screens show each shared agent. */
const agentViewerCounts = new WeakMap<Agent<UIMessage>, number>();

/**
 * Keeps the agent of a saved chat shared while a screen shows it, so another screen of the chat, like the full
 * chat opened from a panel, takes over its running answer. Once no screen shows it, it is released when idle.
 */
function useSharedAgent(agent: Agent<UIMessage>, chatId: string | undefined) {
	useEffect(() => {
		if (!chatId) {
			return;
		}
		agentViewerCounts.set(agent, (agentViewerCounts.get(agent) ?? 0) + 1);
		agentService.registerAgent(chatId, agent);
		return () => {
			agentViewerCounts.set(agent, (agentViewerCounts.get(agent) ?? 1) - 1);
			if (!checkIsAgentRunning(agent)) {
				releaseUnviewedAgent(chatId, agent);
			}
		};
	}, [agent, chatId]);
}

function releaseUnviewedAgent(chatId: string, agent: Agent<UIMessage>) {
	if (agentViewerCounts.get(agent) === 0 && agentService.getAgent(chatId) === agent) {
		agentService.disposeAgent(chatId);
	}
}

/** Agents that already read their chat's stream, by sending a message or by resuming, so they never resume again. */
const agentsReadingServerStream = new WeakSet<Agent<UIMessage>>();

const RESUME_ATTEMPTS = 2;
const RESUME_RETRY_DELAY_MS = 1_000;

/**
 * After a reload, follows the answer the server is still writing, and returns whether it is still waiting
 * for the server to answer. The saved messages only hold an answer once it is complete, so a chat whose
 * last saved message is the user's may have one running.
 */
function useResumeRunningAnswer({
	agent,
	chatId,
	loadedMessages,
	status,
	refetchSavedMessages,
}: {
	agent: Agent<UIMessage>;
	chatId: string | undefined;
	loadedMessages: UIMessage[] | undefined;
	status: UseChatHelpers<UIMessage>['status'];
	refetchSavedMessages: (chatId: string) => Promise<UIMessage[] | undefined>;
}): boolean {
	const [catchingUpAgent, setCatchingUpAgent] = useState<Agent<UIMessage>>();
	const hasServerAnswered = status !== 'ready';

	useEffect(() => {
		if (hasServerAnswered) {
			setCatchingUpAgent(undefined);
		}
	}, [hasServerAnswered]);

	useEffect(() => {
		if (
			!chatId ||
			!loadedMessages ||
			!isAwaitingAnswer(loadedMessages) ||
			agentsReadingServerStream.has(agent) ||
			checkIsAgentRunning(agent)
		) {
			return;
		}

		agentsReadingServerStream.add(agent);
		agent.messages = loadedMessages;
		setCatchingUpAgent(agent);
		void followRunningAnswer(agent, () => refetchSavedMessages(chatId)).finally(() =>
			setCatchingUpAgent((current) => (current === agent ? undefined : current)),
		);
	}, [agent, chatId, loadedMessages, refetchSavedMessages]);

	return catchingUpAgent === agent && !hasServerAnswered;
}

/**
 * Reconnects to the running answer. When the server has no run, a complete answer is in the saved messages,
 * fetched again to show it. A run that just started on another instance may not be announced yet, hence
 * the second attempt.
 */
async function followRunningAnswer(
	agent: Agent<UIMessage>,
	refetchSavedMessages: () => Promise<UIMessage[] | undefined>,
): Promise<void> {
	for (let attempt = 1; attempt <= RESUME_ATTEMPTS; attempt++) {
		await agent.resumeStream();
		if (!isAwaitingAnswer(agent.messages)) {
			return;
		}
		const savedMessages = await refetchSavedMessages();
		if (!savedMessages || !isAwaitingAnswer(savedMessages) || attempt === RESUME_ATTEMPTS) {
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, RESUME_RETRY_DELAY_MS));
		if (checkIsAgentRunning(agent)) {
			return;
		}
	}
}

/** A pin made before the admin last reset everyone to the default no longer applies. */
function getActivePin(pin: ModelPin | null, pinsResetAt: string | null | undefined): LlmSelectedModel | null {
	if (!pin) {
		return null;
	}
	const { pinsResetAt: pinnedUnderReset, ...model } = pin;
	if (pinsResetAt && pinnedUnderReset !== pinsResetAt) {
		return null;
	}
	return model;
}

function isAwaitingAnswer(messages: UIMessage[]): boolean {
	return messages.at(-1)?.role === 'user';
}

/**
 * User messages without the optimistic copy the server has not acknowledged yet: while the agent
 * runs, a last user message without a source may still be that copy.
 */
function getSettledUserMessages(messages: UIMessage[], isRunning: boolean): UIMessage[] {
	const userMessages = messages.filter((message) => message.role === 'user');
	const isAwaitingAcknowledgement = isRunning && userMessages.at(-1)?.source === undefined;
	return isAwaitingAcknowledgement ? userMessages.slice(0, -1) : userMessages;
}

/** What to ask when someone attaches files without typing anything. */
function defaultAttachmentPrompt({
	images,
	documents,
}: {
	images?: { length: number };
	documents?: { length: number };
}): string {
	if (documents?.length) {
		return images?.length ? 'Have a look at these files' : 'Have a look at this data';
	}
	return images?.length ? 'Describe this image' : '';
}

/**
 * Both kinds of attachment ride along as file parts, so the optimistic message shows them
 * straight away. An image carries its bytes as a data URL; a document is already in
 * permanent storage and carries the path it was saved at.
 */
function attachmentsToFileUIParts({ images, documents }: Pick<SendMessageArgs, 'images' | 'documents'>): FileUIPart[] {
	return [
		...(images ?? []).map((image) => ({
			type: 'file' as const,
			mediaType: image.mediaType,
			url: `data:${image.mediaType};base64,${image.data}`,
		})),
		...(documents ?? []).map((document) => ({
			type: 'file' as const,
			mediaType: document.mediaType,
			filename: document.filename,
			url: document.path,
		})),
	];
}

/** Dispose inactive agents to free up memory */
export const useDisposeInactiveAgents = () => {
	const chatId = useParams({ strict: false }).chatId;
	const prevChatIdRef = usePrevRef(chatId);

	useEffect(() => {
		if (!prevChatIdRef.current || chatId === prevChatIdRef.current) {
			return;
		}

		const agentIdToDispose = prevChatIdRef.current;
		const agent = agentService.getAgent(agentIdToDispose);
		if (!agent) {
			return;
		}

		const isRunning = checkIsAgentRunning(agent);
		if (!isRunning) {
			agentService.disposeAgent(agentIdToDispose);
		}
	}, [chatId, prevChatIdRef]);
};
