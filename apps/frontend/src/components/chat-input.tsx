import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
	Plus,
	PencilRuler,
	Database,
	Library,
	Paperclip,
	AlertTriangle,
	Shield,
	Check,
	MessageCircleOff,
	LockKeyhole,
	SquarePlus,
} from 'lucide-react';
import { ATTACHMENT_ACCEPT, IMAGE_ATTACHMENT_ACCEPT } from '@nao/shared/attachments';
import { extractConnectorMentions, toStoryReferenceMentionId } from '@nao/shared';
import { story } from '@nao/shared/tools';
import { isModifierPressed } from '@nao/shared/keyboard-shortcut';
import { Button, ChatButton, MicButton } from './ui/button';
import { SlidingWaveform } from './chat-input-sliding-waveform';
import {
	ChatPrompt,
	DATABASE_MENTION_TRIGGER,
	openMentionMenuAtEnd,
	openReferenceMenuAtEnd,
	readPromptMessage,
	SKILL_MENTION_TRIGGER,
	STORY_REFERENCE_MENTION_TRIGGER,
	useStoryMentionOptions,
	useStoryReferenceOptions,
} from './chat-input-prompt';
import { ChatInputAnimatedBorder } from './chat-input-animated-border';
import { ConversationCostWarning } from './chat-input-conversation-cost-warning';
import { ChatInputModelSelect } from './chat-input-model-select';
import { McpDisconnectDialog } from './mcp-connection-row';
import { McpConnectorsSubmenu, McpReconnectShortcut } from './mcp-connectors-menu';
import { ChatInputMessageQueue, SteerOrQueueButton, steerOnEnterStorage } from './chat-input-message-queue';
import { ChatInputAttachmentPreview } from './chat-input-attachment-preview';
import { ManagedCreditsExhausted } from './managed-credits-exhausted';
import { ContactSupportButton } from './contact-support-dialog';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from './ui/dropdown-menu';
import type { McpServerStatus } from '@nao/shared';
import type { MentionOption, PromptHandle, SelectedMention } from 'prompt-mentions';
import type { FormEvent } from 'react';
import type { CitationData } from '@nao/shared/types';
import type { AgentHelpers, SubmittedMessage } from '@/hooks/use-agent';
import type { ChatAllowanceExhaustedScope } from '@/lib/ai';
import type { StoryReferences } from '@/lib/story-reference';
import type { QueuedMessage } from '@/types/chat-message-queue';
import { isMcpUsable, needsMcpSignIn } from '@/lib/mcp-connection';
import { useMcpContext } from '@/contexts/mcp';
import { ContextWindowRing } from '@/components/ui/chat-input-context-window-ring';
import { SimpleTooltip } from '@/components/ui/tooltip';

import { InputGroup, InputGroupAddon } from '@/components/ui/input-group';
import { Callout } from '@/components/ui/callout';
import { trpc } from '@/main';
import { useAgentContext, useAgentMessagesSelector } from '@/contexts/agent.provider';
import { FollowUpFiller } from '@/contexts/set-chat-input-callback';
import { useTranscribe } from '@/hooks/use-transcribe';
import { useAttachmentUpload } from '@/hooks/use-attachment-upload';
import {
	hasManagedCreditsForRequest,
	parseBudgetError,
	parseChatAllowanceExhaustedError,
	parseManagedCreditsError,
	usesChatAllowance,
	NEW_CHAT_ID,
} from '@/lib/ai';
import { cn } from '@/lib/utils';
import { useChatId } from '@/hooks/use-chat-id';
import { useChatDraft } from '@/hooks/use-chat-draft';
import { useCanManagePersonalSkills } from '@/hooks/use-can-manage-personal-skills';
import { useModelSelection } from '@/hooks/use-model-selection';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';
import { syncFollowUpPrompt, useFollowUpNavigation } from '@/hooks/use-follow-up-navigation';
import { useCanUseAdminMode } from '@/hooks/use-can-use-admin-mode';
import { usePermissions } from '@/hooks/use-permissions';
import { getShortcut } from '@/lib/keyboard-shortcuts';
import { matchesShortcut } from '@/lib/platform';
import { useLocalStorage } from '@/hooks/use-local-storage';
import {
	STORIES_ROOT_ID,
	TABLES_ROOT_ID,
	toStoryFolderReferenceOption,
	toStoryReferenceOption,
} from '@/lib/reference-mention-menu';
import { hasAnyStoryReference, mayCarryStories, readDroppedReferences } from '@/lib/story-reference';
import { takePendingStoryReferences, usePendingStoryReferences } from '@/stores/story-references';
import { fetchFileFromUrl, isStoredFilePath } from '@/lib/attachments';
import { messageQueueStore } from '@/stores/chat-message-queue';
import {
	takeChatInputAttachRequest,
	toStoredDocument,
	useChatInputAttachRequest,
} from '@/stores/chat-input-attachments';
import { chatInputRestoreStore, useChatInputRestore } from '@/stores/chat-input-restore';
import { useChatInputFocusRequest } from '@/stores/chat-input-focus';
import { EMPTY_CHAT_DRAFT } from '@/stores/chat-drafts';
import { ChatPendingCitationStore, chatPendingCitationStore, toMessageCitations } from '@/stores/chat-pending-citation';
import { useChatPendingCitations } from '@/hooks/use-chat-pending-citation';
import {
	removeCitationTokens,
	replacePromptText,
	toContextMentions,
	withCitationPillsOf,
	writeCitedText,
} from '@/lib/citation-mention';
import { useCitationPills } from '@/hooks/use-citation-pills';
import { useOpenCitation } from '@/hooks/use-open-citation';
import { CitationPillPreview } from '@/components/citation-pill-preview';
import { useEffectiveUserGroupFeatures } from '@/hooks/use-effective-user-group-features';
import { ChatInputSuggestions, SuggestionCard } from '@/components/chat-input-suggestions';
import { runWithStoryBeforeAgentSend, useStoryBeforeAgentSend } from '@/contexts/story-before-agent-send';
import { useIsCloud } from '@/hooks/use-nao-mode';

const cycleModelShortcut = getShortcut('cycle-model').shortcut;
const swapSteerQueueShortcut = getShortcut('swap-steer-queue').shortcut;
const TRIAL_DOCUMENTS_DISABLED_REASON = 'Documents can be attached once your project is set up. Images work now.';

type ChatInputVariant = 'default' | 'onboarding';

type SubmitChatMessage = (message: SubmittedMessage) => Promise<void>;

type ChatInputBaseProps = {
	promptRef: React.RefObject<PromptHandle | null>;
	className?: string;
	variant?: ChatInputVariant;
	placeholder?: string;
	initialText?: string;
	initialCitations?: CitationData[];
	onCancel?: () => void;
	onSubmitMessage: SubmitChatMessage;
	allowQueueing?: boolean;
	fillsFromFollowUps?: boolean;
	acceptsPendingStoryReferences?: boolean;
	adminModeAvailable?: boolean;
	/** Shown in place of the budget banner when no budget limit is near. */
	conversationCostWarning?: React.ReactNode;
	showsContextWindow?: boolean;
};

type ChatInputInlineProps = {
	className?: string;
	initialText: string;
	initialCitations?: CitationData[];
	onCancel?: () => void;
	onSubmitMessage: AgentHelpers['queueOrSendMessage'];
};

export function ChatInput({
	variant = 'default',
	placeholder,
	acceptsPendingStoryReferences = false,
	adminModeAvailable = true,
	showsContextWindow = true,
	showsConversationCostWarning = true,
	onSubmitMessage,
	onNewConversation,
}: {
	variant?: ChatInputVariant;
	placeholder?: string;
	acceptsPendingStoryReferences?: boolean;
	/** False for conversations with a dedicated agent, which admin mode would replace. */
	adminModeAvailable?: boolean;
	/** False when the chat overview already shows the context window usage. */
	showsContextWindow?: boolean;
	/** False when the docked chat overview already shows the conversation cost warning. */
	showsConversationCostWarning?: boolean;
	/** Takes the message in place of the agent, for a conversation that has to be created first. */
	onSubmitMessage?: SubmitChatMessage;
	/** Starts over a conversation that lives outside the chat routes, such as an editor panel. */
	onNewConversation?: () => void;
}) {
	const promptRef = useRef<PromptHandle>(null);
	const { queueOrSendMessage } = useAgentContext();
	useKeyboardShortcuts({ 'focus-chat-input': () => promptRef.current?.focus() });

	return (
		<ChatInputBase
			promptRef={promptRef}
			variant={variant}
			placeholder={placeholder}
			onSubmitMessage={onSubmitMessage ?? queueOrSendMessage}
			allowQueueing
			fillsFromFollowUps
			acceptsPendingStoryReferences={acceptsPendingStoryReferences}
			adminModeAvailable={adminModeAvailable}
			conversationCostWarning={
				showsConversationCostWarning ? <ConversationCostWarning onNewConversation={onNewConversation} /> : null
			}
			showsContextWindow={showsContextWindow}
		/>
	);
}

export function ChatInputInline({
	className,
	initialText,
	initialCitations,
	onCancel,
	onSubmitMessage,
}: ChatInputInlineProps) {
	const promptRef = useRef<PromptHandle>(null);

	return (
		<ChatInputBase
			promptRef={promptRef}
			className={className}
			initialText={initialText}
			initialCitations={initialCitations}
			onCancel={onCancel}
			onSubmitMessage={onSubmitMessage}
		/>
	);
}

function ChatInputBase({
	promptRef,
	className,
	variant = 'default',
	placeholder,
	initialText,
	initialCitations,
	onCancel,
	onSubmitMessage,
	allowQueueing,
	fillsFromFollowUps = false,
	acceptsPendingStoryReferences = false,
	adminModeAvailable = true,
	conversationCostWarning,
	showsContextWindow = true,
}: ChatInputBaseProps) {
	const inputTextRef = useRef('');
	const [hasInputText, setHasInputText] = useState(false);
	const [mentionsActivated, setMentionsActivated] = useState(() => Boolean(initialText));
	const [managedCreditDialogOpen, setManagedCreditDialogOpen] = useState(false);
	const [verifiedManagedCreditError, setVerifiedManagedCreditError] = useState<Error>();
	const [ownCitationStore] = useState(() => new ChatPendingCitationStore());
	const citationStore = allowQueueing ? chatPendingCitationStore : ownCitationStore;
	const activateMentions = useCallback(() => {
		setMentionsActivated(true);
	}, []);
	useEffect(() => runWhenIdle(activateMentions), [activateMentions]);
	const {
		isRunning,
		cancelAgent,
		isLoadingMessages,
		adminMode,
		setAdminMode,
		setMentions,
		submitQueuedMessageNow,
		steerQueuedMessage,
		error,
		clearError,
		selectedModel,
		mode,
	} = useAgentContext();
	const isSwapShortcutRef = useRef(false);
	const [steerOnEnter] = useLocalStorage(steerOnEnterStorage);
	const navigate = useNavigate();
	const { isAdmin, isOrgAdmin } = usePermissions();
	const canUseAdminMode = useCanUseAdminMode();
	const { storyCreationEnabled } = useEffectiveUserGroupFeatures();
	const storyMentionOptions = useStoryMentionOptions(storyCreationEnabled);
	const pendingStoryReferences = usePendingStoryReferences();
	const [isDragging, setIsDragging] = useState(false);
	const mentionsEnabled = mentionsActivated || hasAnyStoryReference(pendingStoryReferences) || isDragging;
	const { options: storyReferenceOptions, isLoaded: areReferenceableStoriesLoaded } = useStoryReferenceOptions({
		excludeCurrentChat: true,
		enabled: mentionsEnabled,
	});
	const chatId = useChatId();
	const [mentionedConnectors, setMentionedConnectors] = useState('');
	const updateInputText = useCallback(
		(value: string) => {
			inputTextRef.current = value;
			setHasInputText(value.trim().length > 0);
			setMentionedConnectors(extractConnectorMentions(value).join('\n'));
			syncFollowUpPrompt(chatId, value, fillsFromFollowUps);
		},
		[chatId, fillsFromFollowUps],
	);
	const citationScope = chatId ?? NEW_CHAT_ID;
	const storyBeforeAgentSend = useStoryBeforeAgentSend();

	const isAdminMode = canUseAdminMode && adminMode;
	const adminModeLocked = useAgentMessagesSelector((messages) => messages.some((message) => message.role === 'user'));
	const handleSelectAdminMode = useCallback(() => {
		if (!adminModeLocked) {
			setAdminMode(!isAdminMode);
			return;
		}
		if (isAdminMode) {
			return;
		}
		navigate({ to: '/', search: { admin: true } });
	}, [adminModeLocked, isAdminMode, setAdminMode, navigate]);
	const { canCycleModels, cycleModel } = useModelSelection();
	const project = useQuery(trpc.project.getCurrent.queryOptions());
	const hasProject = project.data != null;
	const isTrial = useIsCloud() && project.data === null;
	const uploadLimits = useQuery({
		...trpc.storage.getUploadLimits.queryOptions(),
		enabled: hasProject,
	});
	const attachmentUpload = useAttachmentUpload({
		documentsEnabled: isTrial ? false : uploadLimits.data?.enabled,
		documentsDisabledReason: isTrial ? TRIAL_DOCUMENTS_DISABLED_REASON : undefined,
		maxDocumentSizeMb: uploadLimits.data?.maxFileSizeMb ?? 0,
	});
	const chatInputRestore = useChatInputRestore(!!allowQueueing);

	const agentSettings = useQuery({
		...trpc.project.getAgentSettings.queryOptions(),
		enabled: hasProject,
	});
	const transcribeModels = useQuery({
		...trpc.project.getKnownTranscribeModels.queryOptions(),
		enabled: hasProject,
	});
	const isTranscribeEnabled = hasProject && (agentSettings.data?.transcribe?.enabled ?? false);
	const hasTranscribeProvider = Object.values(transcribeModels.data ?? {}).some((p) => p.hasKey);
	const isTranscribeReady = isTranscribeEnabled && hasTranscribeProvider;

	const budgetStatus = useQuery({
		...trpc.budget.checkBudgetStatus.queryOptions({ provider: selectedModel?.provider ?? 'openai' }),
		enabled: hasProject && !!selectedModel?.provider && selectedModel.provider !== 'nao',
		refetchOnWindowFocus: false,
	});
	const managedCreditError = parseManagedCreditsError(error);
	const requiredBalanceMicroUsd = managedCreditError?.requiredBalanceMicroUsd;
	const isManagedModel = selectedModel?.provider === 'nao';
	const isExample = mode === 'example';
	const checksManagedCredits = variant !== 'onboarding' && !isExample && isManagedModel;
	const managedCredit = useQuery({
		...trpc.account.getManagedCreditStatus.queryOptions(),
		enabled: hasProject && checksManagedCredits,
		refetchInterval: requiredBalanceMicroUsd ? 5_000 : false,
		refetchOnWindowFocus: 'always',
	});
	const refetchManagedCredit = managedCredit.refetch;
	const currentBalanceMicroUsd = managedCredit.data?.balanceMicroUsd;
	const hasVerifiedManagedCreditBalance = verifiedManagedCreditError === error;
	const isManagedCreditsBlocked =
		checksManagedCredits &&
		(managedCredit.data?.hasCredits === false ||
			(requiredBalanceMicroUsd !== undefined &&
				(!hasVerifiedManagedCreditBalance ||
					!hasManagedCreditsForRequest(currentBalanceMicroUsd, requiredBalanceMicroUsd))));
	const allowanceExhaustedScope = usesChatAllowance(hasProject, mode)
		? parseChatAllowanceExhaustedError(error)
		: null;
	const attachRequest = useChatInputAttachRequest(
		!!allowQueueing && !allowanceExhaustedScope && !isManagedCreditsBlocked,
	);
	const isSendBlocked =
		!!parseBudgetError(error) ||
		!!allowanceExhaustedScope ||
		(hasProject && budgetStatus.data?.level === 'exceeded') ||
		isManagedCreditsBlocked;

	useEffect(() => {
		if (!error || !checksManagedCredits || requiredBalanceMicroUsd === undefined) {
			return;
		}
		let cancelled = false;
		setVerifiedManagedCreditError(undefined);
		setManagedCreditDialogOpen(true);
		void refetchManagedCredit().then(({ data, isSuccess }) => {
			if (cancelled) {
				return;
			}
			if (isSuccess && hasManagedCreditsForRequest(data?.balanceMicroUsd, requiredBalanceMicroUsd)) {
				setManagedCreditDialogOpen(false);
				clearError();
				return;
			}
			if (isSuccess) {
				setVerifiedManagedCreditError(error);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [error, checksManagedCredits, requiredBalanceMicroUsd, refetchManagedCredit, clearError]);

	useEffect(() => {
		if (
			!hasVerifiedManagedCreditBalance ||
			requiredBalanceMicroUsd === undefined ||
			!hasManagedCreditsForRequest(currentBalanceMicroUsd, requiredBalanceMicroUsd)
		) {
			return;
		}
		setManagedCreditDialogOpen(false);
		clearError();
	}, [hasVerifiedManagedCreditBalance, requiredBalanceMicroUsd, currentBalanceMicroUsd, clearError]);

	const [micWarning, setMicWarning] = useState(false);
	const micWarningTimer = useRef(0);
	const dropZoneRef = useRef<HTMLDivElement>(null);

	const focusRequest = useChatInputFocusRequest();
	useEffect(() => promptRef.current?.focus(), [chatId, promptRef, focusRequest]);

	/** Writes a sent message back into the prompt, its `❝[1]` and `@[id]` tokens turned back into pills. */
	const fillPrompt = useCallback(
		(text: string, citations: CitationData[] = [], mentions: SelectedMention[] = []): string => {
			promptRef.current?.clear();
			const restoredCitations = citationStore.restore(citationScope, citations);
			if (promptRef.current) {
				writeCitedText(promptRef.current, text, restoredCitations, mentions);
			}
			return promptRef.current?.getValue() ?? removeCitationTokens(text);
		},
		[citationScope, citationStore, promptRef],
	);

	const saveDraft = useChatDraft({
		chatId,
		enabled: !!allowQueueing && variant === 'default',
		onRestore: (draft) => {
			if (draft) {
				if (draft.mentions.length > 0) {
					setMentionsActivated(true);
				}
				updateInputText(fillPrompt(draft.text, draft.citations, draft.mentions));
				return;
			}
			promptRef.current?.clear();
			updateInputText('');
		},
	});
	const saveDraftRef = useRef(saveDraft);
	saveDraftRef.current = saveDraft;
	const saveDraftOf = useCallback(
		(text: string) => {
			const snapshot = citationStore.getSnapshot();
			const pendingCitations = snapshot?.chatId === citationScope ? snapshot.citations : [];
			saveDraftRef.current({
				...toMessageCitations(pendingCitations, text),
				mentions: promptRef.current?.getMentions() ?? [],
			});
		},
		[citationStore, citationScope, promptRef],
	);

	const queryClient = useQueryClient();
	const currentProjectId = project.data?.id;

	/** Stories past the referenceable list, such as older ones in a large project, are resolved one by one. */
	const findStoryReferenceOption = useCallback(
		async (storyId: string): Promise<MentionOption | null> => {
			const option = storyReferenceOptions.find(
				(storyOption) => storyOption.id === toStoryReferenceMentionId(storyId),
			);
			if (option) {
				return option;
			}
			const resolved = await queryClient
				.fetchQuery(trpc.story.resolve.queryOptions({ storyId }))
				.catch(() => null);
			return resolved &&
				!resolved.isArchived &&
				resolved.chatId !== chatId &&
				resolved.projectId === currentProjectId
				? toStoryReferenceOption(resolved)
				: null;
		},
		[storyReferenceOptions, queryClient, chatId, currentProjectId],
	);

	const storyFolders = useQuery({
		...trpc.storyFolder.listTree.queryOptions({ archived: false }),
		enabled: hasProject && mentionsEnabled,
	});

	/** A drop can land before the folder tree has loaded, so the tree is awaited rather than read from the query. */
	const findFolderReferenceOption = useCallback(
		async (folderId: string): Promise<MentionOption | null> => {
			const folders = await queryClient
				.ensureQueryData(trpc.storyFolder.listTree.queryOptions({ archived: false }))
				.catch(() => []);
			const folder = folders.find((storyFolder) => storyFolder.id === folderId);
			return folder ? toStoryFolderReferenceOption(folder) : null;
		},
		[queryClient],
	);

	const addStoryReferences = useCallback(
		async ({ storyIds, folderIds }: StoryReferences) => {
			const options = await Promise.all([
				...storyIds.map(findStoryReferenceOption),
				...folderIds.map(findFolderReferenceOption),
			]);
			for (const option of options) {
				if (option) {
					promptRef.current?.appendMention(option, STORY_REFERENCE_MENTION_TRIGGER);
				}
			}
			requestAnimationFrame(() => promptRef.current?.focus());
		},
		[findStoryReferenceOption, findFolderReferenceOption, promptRef],
	);

	const areReferencesLoaded = areReferenceableStoriesLoaded && storyFolders.isSuccess;

	useEffect(() => {
		if (!acceptsPendingStoryReferences || !hasAnyStoryReference(pendingStoryReferences) || !areReferencesLoaded) {
			return;
		}
		const references = takePendingStoryReferences();
		if (hasAnyStoryReference(references)) {
			addStoryReferences(references);
		}
	}, [acceptsPendingStoryReferences, pendingStoryReferences, areReferencesLoaded, addStoryReferences]);

	useEffect(() => {
		if (!allowQueueing || !chatInputRestore) {
			return;
		}

		chatInputRestoreStore.clear();
		updateInputText(fillPrompt(chatInputRestore.text, chatInputRestore.citations, chatInputRestore.mentions));
		attachmentUpload.clearAttachments();
		attachmentUpload.restoreDocuments(chatInputRestore.documents);

		const restoreImages = async () => {
			const downloads = await Promise.allSettled(
				chatInputRestore.images.map(({ url }, index) => fetchFileFromUrl(url, `image-${index + 1}`)),
			);
			const files = downloads.flatMap((download) => (download.status === 'fulfilled' ? [download.value] : []));
			await attachmentUpload.addFiles(files);
			requestAnimationFrame(() => promptRef.current?.focus());
		};
		restoreImages();
	}, [allowQueueing, chatInputRestore]); // eslint-disable-line react-hooks/exhaustive-deps

	useEffect(() => {
		if (!attachRequest) {
			return;
		}
		const request = takeChatInputAttachRequest();
		if (!request) {
			return;
		}
		attachmentUpload.attachStoredDocuments(request.documents);
		requestAnimationFrame(() => promptRef.current?.focus());
	}, [attachRequest]); // eslint-disable-line react-hooks/exhaustive-deps

	const { attachStoredDocuments, attachImageFromUrl } = attachmentUpload;
	const attachMentionedFile = useCallback(
		(file: { path: string; filename: string }) => {
			if (isStoredFilePath(file.path)) {
				attachStoredDocuments([toStoredDocument(file)]);
				return;
			}
			attachImageFromUrl(file.path, file.filename);
		},
		[attachStoredDocuments, attachImageFromUrl],
	);

	useEffect(() => {
		const el = dropZoneRef.current;
		if (!el) {
			return;
		}

		let dragCounter = 0;

		const handleDragEnter = (e: DragEvent) => {
			e.preventDefault();
			dragCounter++;
			if (e.dataTransfer?.types.includes('Files') || mayCarryStories(e.dataTransfer)) {
				setIsDragging(true);
			}
		};

		const handleDragLeave = (e: DragEvent) => {
			e.preventDefault();
			dragCounter--;
			if (dragCounter === 0) {
				setIsDragging(false);
			}
		};

		const handleDragOver = (e: DragEvent) => {
			e.preventDefault();
		};

		const handleDrop = (e: DragEvent) => {
			e.preventDefault();
			dragCounter = 0;
			setIsDragging(false);
			const references = readDroppedReferences(e.dataTransfer);
			if (hasAnyStoryReference(references)) {
				addStoryReferences(references);
				return;
			}
			if (e.dataTransfer?.files) {
				attachmentUpload.addFiles(e.dataTransfer.files);
			}
		};

		el.addEventListener('dragenter', handleDragEnter);
		el.addEventListener('dragleave', handleDragLeave);
		el.addEventListener('dragover', handleDragOver);
		el.addEventListener('drop', handleDrop);
		return () => {
			el.removeEventListener('dragenter', handleDragEnter);
			el.removeEventListener('dragleave', handleDragLeave);
			el.removeEventListener('dragover', handleDragOver);
			el.removeEventListener('drop', handleDrop);
		};
	}, [attachmentUpload.addFiles, addStoryReferences]); // eslint-disable-line

	useEffect(() => {
		const handler = (e: ClipboardEvent) => {
			if (dropZoneRef.current?.contains(e.target as Node)) {
				attachmentUpload.handlePaste(e);
			}
		};
		document.addEventListener('paste', handler);
		return () => document.removeEventListener('paste', handler);
	}, [attachmentUpload.handlePaste]); // eslint-disable-line

	const showMicWarning = useCallback(() => {
		setMicWarning(true);
		window.clearTimeout(micWarningTimer.current);
		micWarningTimer.current = window.setTimeout(() => setMicWarning(false), 5000);
	}, []);

	const runGuardedAgentSend = useCallback(
		(send: () => Promise<void>) =>
			runWithStoryBeforeAgentSend({
				beforeSend: () => (chatId ? storyBeforeAgentSend.run(chatId) : Promise.resolve({ canSend: true })),
				send,
			}),
		[chatId, storyBeforeAgentSend],
	);

	const submitQueuedMessageWithGuard = useCallback(
		async (messageId: string) => {
			await runGuardedAgentSend(() => submitQueuedMessageNow(messageId));
		},
		[runGuardedAgentSend, submitQueuedMessageNow],
	);

	const submitMessage = useCallback(
		async (text: string, currentMentions: SelectedMention[] = []) => {
			const trimmedInput = text.trim();
			const citationSnapshot = citationStore.getSnapshot();
			const pendingCitations =
				citationSnapshot && citationSnapshot.chatId === citationScope ? citationSnapshot.citations : [];
			const hasCitation = pendingCitations.length > 0;

			if (!trimmedInput && !attachmentUpload.hasAttachments && !hasCitation) {
				if (isRunning && allowQueueing) {
					const queue = messageQueueStore.getSnapshot(chatId);
					if (queue?.length) {
						await submitQueuedMessageWithGuard(queue[0].id);
					}
				}
				return;
			}

			if (
				(isRunning && !allowQueueing) ||
				isSendBlocked ||
				attachmentUpload.isPreparing ||
				attachmentUpload.hasErrors
			) {
				return;
			}

			await runGuardedAgentSend(() => {
				const message = toMessageCitations(pendingCitations, trimmedInput);
				const citations = message.citations.length > 0 ? message.citations : undefined;
				if (hasCitation) {
					citationStore.clear();
				}

				const mentions = toContextMentions(currentMentions);
				setMentions(mentions);
				promptRef.current?.clear();
				updateInputText('');
				saveDraft(EMPTY_CHAT_DRAFT);

				const { images, documents } = attachmentUpload.getPayload();
				attachmentUpload.clearAttachments();

				const steer = steerOnEnter !== isSwapShortcutRef.current;
				isSwapShortcutRef.current = false;
				return onSubmitMessage({ text: message.text, images, documents, citations, mentions, steer });
			});
		},
		[
			onSubmitMessage,
			isRunning,
			allowQueueing,
			isSendBlocked,
			setMentions,
			promptRef,
			attachmentUpload,
			chatId,
			citationStore,
			citationScope,
			runGuardedAgentSend,
			submitQueuedMessageWithGuard,
			steerOnEnter,
			updateInputText,
			saveDraft,
		],
	);

	const submitTranscription = useCallback(
		(text: string) => submitMessage(withCitationPillsOf(promptRef.current?.getValue() ?? '', text)),
		[submitMessage, promptRef],
	);

	const {
		state: transcribeState,
		toggle: toggleRecording,
		isRecording,
		isTranscribing,
		analyserRef,
	} = useTranscribe({ onTranscribed: submitTranscription });

	useEffect(() => {
		if (typeof initialText !== 'string') {
			return;
		}
		updateInputText(fillPrompt(initialText, initialCitations));
		promptRef.current?.focus();
	}, [initialText, initialCitations, fillPrompt, promptRef, updateInputText]);

	const handleSubmitMessage = async (e: FormEvent) => {
		e.preventDefault();
		const message = promptRef.current
			? readPromptMessage(promptRef.current)
			: { text: inputTextRef.current, mentions: [] };
		await submitMessage(message.text, message.mentions);
	};
	const pendingCitations = useChatPendingCitations(citationStore, citationScope);
	const removePendingCitation = useCallback(
		(id: string) => citationStore.remove(citationScope, id),
		[citationScope, citationStore],
	);
	const citationPills = useCitationPills({
		promptRef,
		containerRef: dropZoneRef,
		citations: pendingCitations,
		scope: citationScope,
		onRemove: removePendingCitation,
	});
	const fillFromFollowUp = useCallback(
		(text: string) => {
			if (promptRef.current) {
				replacePromptText(promptRef.current, text, citationPills.options);
			}
			requestAnimationFrame(() => promptRef.current?.focus());
		},
		[promptRef, citationPills.options],
	);
	const findPendingCitation = useCallback(
		(id: string) => pendingCitations.find((citation) => citation.id === id),
		[pendingCitations],
	);
	const openCitation = useOpenCitation();
	const isInputEmpty = !hasInputText && !attachmentUpload.hasAttachments;

	const skills = useQuery({ ...trpc.skill.list.queryOptions(), enabled: hasProject && mentionsEnabled });
	const canManagePersonalSkills = useCanManagePersonalSkills();
	const databaseObjects = useQuery({
		...trpc.project.getDatabaseObjects.queryOptions(),
		enabled: hasProject && mentionsEnabled,
	});
	const hasSkills = hasProject && Boolean(skills.data?.length);
	const canCreateSkill = hasProject && canManagePersonalSkills;
	const [isNewSkillOpen, setIsNewSkillOpen] = useState(false);
	const hasDatabases = hasProject && Boolean(databaseObjects.data?.length);
	const shortcutPlaceholder = buildShortcutPlaceholder({
		hasContext: hasDatabases || storyReferenceOptions.length > 0,
		hasSkills,
		hasStoryMode: storyMentionOptions.length > 0,
	});
	const effectivePlaceholder =
		isRunning && allowQueueing
			? 'Queue a follow-up, or steer the answer...'
			: variant === 'onboarding'
				? 'Tell me where you are starting from...'
				: (placeholder ?? shortcutPlaceholder);

	const handleEditQueuedMessage = useCallback(
		({ text, citations }: QueuedMessage) => {
			updateInputText(fillPrompt(text, citations));
			promptRef.current?.focus();
		},
		[fillPrompt, promptRef, updateInputText],
	);

	const openMentionMenu = useCallback(
		(trigger: string) => {
			activateMentions();
			if (promptRef.current) {
				openMentionMenuAtEnd(promptRef.current, trigger);
			}
		},
		[promptRef, activateMentions],
	);

	const openReferenceMenu = useCallback(
		(rootId: string) => {
			activateMentions();
			if (promptRef.current) {
				openReferenceMenuAtEnd(promptRef.current, rootId);
			}
		},
		[promptRef, activateMentions],
	);

	const { servers } = useMcpContext();
	const handlePromptChange = useCallback(
		(value: string) => {
			if (value.length > 0) {
				setMentionsActivated(true);
			}
			updateInputText(value);
			saveDraftOf(value);
		},
		[updateInputText, saveDraftOf],
	);
	const connectorToConnect = servers?.find(
		(server) =>
			isMcpUsable(server) && mentionedConnectors.split('\n').includes(server.name) && needsMcpSignIn(server),
	);

	const newSkillDialog = useMemo(
		() => ({ isOpen: isNewSkillOpen, onOpenChange: setIsNewSkillOpen }),
		[isNewSkillOpen],
	);

	const sendWithClickModifier = (event: React.MouseEvent<HTMLButtonElement>) => {
		isSwapShortcutRef.current = isModifierPressed(event);
		void handleSubmitMessage(event);
	};

	const rememberSwapShortcut = (event: React.KeyboardEvent) => {
		isSwapShortcutRef.current = matchesShortcut(event.nativeEvent, swapSteerQueueShortcut);
	};

	const selectFollowUp = useFollowUpNavigation({
		chatId,
		promptRef: inputTextRef,
		enabled: fillsFromFollowUps,
		onSelect: fillFromFollowUp,
	});

	const handleKeyDown = useCallback(
		(event: React.KeyboardEvent) => {
			const isTypingInPrompt = event.target instanceof HTMLElement && event.target.isContentEditable;
			if (!isTypingInPrompt) {
				return;
			}
			if (canCycleModels && matchesShortcut(event.nativeEvent, cycleModelShortcut)) {
				event.preventDefault();
				cycleModel();
				return;
			}
			selectFollowUp(event);
		},
		[canCycleModels, cycleModel, selectFollowUp],
	);

	return (
		<div ref={dropZoneRef} className={cn('px-3 pb-3 pt-0 md:px-3 md:pb-3 max-w-3xl w-full mx-auto', className)}>
			{allowanceExhaustedScope ? (
				<ChatAllowanceExhausted scope={allowanceExhaustedScope} />
			) : (
				<>
					<ChatInputMessageQueue
						onEditMessage={handleEditQueuedMessage}
						onSubmitNow={submitQueuedMessageWithGuard}
						onSteer={steerQueuedMessage}
					/>
					<BudgetBanner fallback={conversationCostWarning} />
					{allowQueueing && !isAdminMode && (
						<ChatInputSuggestions
							storyCreationEnabled={storyCreationEnabled}
							isHidden={hasInputText}
							mentionedConnector={connectorToConnect?.name}
						/>
					)}
				</>
			)}
			{isAdminMode ? <ChatInputAdminBadge /> : null}

			{isManagedCreditsBlocked && (
				<>
					<ManagedCreditsExhausted
						open={managedCreditDialogOpen}
						onOpenChange={setManagedCreditDialogOpen}
						canAddProviderKey={isAdmin}
						creditOrganizationId={isOrgAdmin ? managedCredit.data?.organization?.id : undefined}
					/>
					<ManagedCreditsLockedComposer
						isExample={isExample}
						onOpen={() => setManagedCreditDialogOpen(true)}
					/>
				</>
			)}
			<form
				onSubmit={handleSubmitMessage}
				onKeyDownCapture={rememberSwapShortcut}
				onKeyDown={handleKeyDown}
				className={cn('@container mx-auto relative', isManagedCreditsBlocked && 'hidden')}
			>
				<InputGroup
					htmlFor='chat-input'
					className={cn(
						'bg-background dark:bg-background shadow-xs border-none max-md:rounded-4xl',
						isDragging && 'ring-2 ring-primary/50 border-primary',
						isAdminMode && 'ring-4 ring-amber-500/60',
					)}
				>
					{!isAdminMode && (variant === 'default' || variant === 'onboarding') && <ChatInputAnimatedBorder />}
					<ChatInputAttachmentPreview
						attachments={attachmentUpload.attachments}
						rejection={attachmentUpload.rejection}
						onRemove={attachmentUpload.removeAttachment}
					/>
					{fillsFromFollowUps && <FollowUpFiller onFill={fillFromFollowUp} />}
					<CitationPillPreview
						containerRef={dropZoneRef}
						findCitation={findPendingCitation}
						onOpen={openCitation}
					/>
					<ChatPrompt
						promptRef={promptRef}
						placeholder={effectivePlaceholder}
						storyCreationEnabled={storyCreationEnabled}
						mentionsEnabled={mentionsEnabled}
						citationOptions={citationPills.options}
						onChange={handlePromptChange}
						onEnter={submitMessage}
						onMentionDeleted={citationPills.handleMentionDeleted}
						onFileMentioned={attachMentionedFile}
						newSkillDialog={newSkillDialog}
					/>

					<input
						ref={attachmentUpload.fileInputRef}
						type='file'
						accept={isTrial ? IMAGE_ATTACHMENT_ACCEPT : ATTACHMENT_ACCEPT}
						multiple
						className='hidden'
						onChange={attachmentUpload.handleFileInputChange}
					/>

					<InputGroupAddon align='block-end'>
						{!isManagedCreditsBlocked &&
							variant !== 'onboarding' &&
							(!isTranscribeReady || (!isRecording && !isTranscribing)) && (
								<ChatInputModelSelect isExample={isExample} />
							)}

						{isTranscribeReady && isRecording && <SlidingWaveform analyserRef={analyserRef} />}

						<div className='flex shrink-0 items-center gap-1.5 md:gap-2 ml-auto relative'>
							{mode !== 'onboarding' && !isAdminMode && !isRecording && !connectorToConnect && (
								<McpReconnectShortcut />
							)}
							{mode !== 'onboarding' && (
								<ChatInputPlusMenu
									hasDatabases={hasDatabases}
									hasStoryReferences={storyReferenceOptions.length > 0}
									hasSkills={hasSkills}
									canCreateSkill={canCreateSkill}
									storyMentions={storyMentionOptions}
									canUseAdminMode={canUseAdminMode && adminModeAvailable}
									isAdminMode={isAdminMode}
									adminModeLocked={adminModeLocked}
									isTrial={isTrial}
									onSelectAdminMode={handleSelectAdminMode}
									onAddAttachment={attachmentUpload.openFilePicker}
									onCreateSkill={() => setIsNewSkillOpen(true)}
									onAddStory={(mention) => {
										promptRef.current?.appendMention({ id: mention.id, label: mention.label }, '#');
									}}
									onOpenMentionMenu={openMentionMenu}
									onOpenReferenceMenu={openReferenceMenu}
									onFocusPrompt={() => promptRef.current?.focus()}
									onMenuOpen={activateMentions}
								/>
							)}

							{onCancel && (
								<Button variant='ghost' type='button' size='sm' onClick={onCancel}>
									Cancel
								</Button>
							)}

							{showsContextWindow && <ContextWindowRing className='@max-xs:hidden' />}

							{isTranscribeReady && isRecording && <RecordingTimer />}
							{hasTranscribeProvider && (
								<MicButton
									state={isTranscribeReady ? transcribeState : 'idle'}
									onClick={isTranscribeReady ? toggleRecording : showMicWarning}
									disabled={isRunning && !allowQueueing}
									className={isRecording || isTranscribing ? undefined : '@max-xs:hidden'}
								/>
							)}
							{micWarning && <MicWarningBanner onDismiss={() => setMicWarning(false)} />}

							{allowQueueing && isRunning && !isInputEmpty ? (
								<SteerOrQueueButton
									disabled={isSendBlocked}
									isDraftSteerable={
										!attachmentUpload.hasAttachments &&
										pendingCitations.length === 0 &&
										!promptRef.current?.getMentions().length
									}
									onSend={sendWithClickModifier}
								/>
							) : allowQueueing && isRunning ? (
								<ChatButton showStop onClick={cancelAgent} type='button' />
							) : (
								<ChatButton
									showStop={isRunning}
									disabled={isLoadingMessages || isInputEmpty || (!isRunning && isSendBlocked)}
									onClick={isRunning ? cancelAgent : handleSubmitMessage}
									type='button'
								/>
							)}
						</div>
					</InputGroupAddon>
				</InputGroup>
			</form>
		</div>
	);
}

function ManagedCreditsLockedComposer({ isExample, onOpen }: { isExample: boolean; onOpen: () => void }) {
	return (
		<InputGroup className='mx-auto h-12 border-none bg-muted/50 shadow-xs dark:bg-muted/30 max-md:rounded-4xl'>
			<button
				type='button'
				className='flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 px-4 text-left text-sm text-muted-foreground'
				onClick={onOpen}
			>
				<LockKeyhole className='size-4 shrink-0' />
				<span className='truncate'>
					<span className='sm:hidden'>Credits required</span>
					<span className='hidden sm:inline'>Credits required to continue chatting</span>
				</span>
			</button>
			<div className='shrink-0 pr-4'>
				<ChatInputModelSelect isExample={isExample} managedCreditsExhausted />
			</div>
		</InputGroup>
	);
}

function ChatAllowanceExhausted({ scope }: { scope: ChatAllowanceExhaustedScope }) {
	const isOnboarding = scope === 'onboarding';
	if (!isOnboarding) {
		return (
			<div className='pb-2'>
				<SuggestionCard
					icon={<MessageCircleOff className='size-4 text-muted-foreground' />}
					message='Example chat limit reached'
					description='Set up your own project to keep chatting with your data.'
				/>
			</div>
		);
	}

	return (
		<Callout icon={MessageCircleOff} className='mb-3 rounded-2xl px-4 py-3 text-sm shadow-xs' role='status'>
			<p className='font-medium text-foreground'>Guided setup chat limit reached</p>
			<p className='mt-1 text-muted-foreground'>
				Your progress is safe. Contact support if you need help completing setup.
			</p>
			<ContactSupportButton>Contact support</ContactSupportButton>
		</Callout>
	);
}

function ChatInputAdminBadge() {
	return (
		<div className='flex justify-end pr-4'>
			<SimpleTooltip
				side='top'
				align='end'
				content='Chat with your internal nao data to understand what users are doing.'
			>
				<span
					className={cn(
						'flex w-fit cursor-help items-center gap-1 mb-1',
						'rounded-t-lg px-2 py-0.5',
						'text-[10px] font-medium text-amber-700 dark:text-amber-300',
						'bg-amber-500/60',
					)}
				>
					<Shield className='size-3' />
					Admin Mode
				</span>
			</SimpleTooltip>
		</div>
	);
}

export function BudgetBanner({ fallback }: { fallback?: React.ReactNode }) {
	const { error, clearError, selectedModel } = useAgentContext();
	const project = useQuery(trpc.project.getCurrent.queryOptions());
	const hasProject = project.data != null;
	const selectedProvider = selectedModel?.provider;
	const prevProviderRef = useRef(selectedProvider);

	useEffect(() => {
		const prev = prevProviderRef.current;
		prevProviderRef.current = selectedProvider;
		if (prev && prev !== selectedProvider && (parseBudgetError(error) || parseManagedCreditsError(error))) {
			clearError();
		}
	}, [selectedProvider, error, clearError]);

	const isManaged = selectedModel?.provider === 'nao';
	const budgetStatus = useQuery({
		...trpc.budget.checkBudgetStatus.queryOptions({ provider: selectedModel?.provider ?? 'openai' }),
		enabled: hasProject && !!selectedModel?.provider && !isManaged,
		refetchOnWindowFocus: 'always',
	});

	const budgetError = parseBudgetError(error);
	const budgetLevel = budgetError ? 'exceeded' : (budgetStatus.data?.level ?? 'ok');
	const budgetMessage = budgetError ?? (budgetLevel !== 'ok' ? budgetStatus.data?.message : null);

	if (!budgetMessage) {
		return fallback ?? null;
	}

	const isExceeded = budgetLevel === 'exceeded';

	return (
		<div className='mb-2 flex items-start gap-2.5 rounded-2xl border border-input/50 bg-muted/50 px-3 py-2.5 text-sm text-muted-foreground animate-in fade-in slide-in-from-bottom-2 duration-200'>
			<AlertTriangle className={cn('size-4 shrink-0 mt-0.5', isExceeded ? 'text-red-500' : 'text-amber-500')} />
			<p className='flex-1 min-w-0'>{budgetMessage}</p>
		</div>
	);
}

function ChatInputPlusMenu({
	hasDatabases,
	hasStoryReferences,
	hasSkills,
	canCreateSkill,
	storyMentions,
	canUseAdminMode,
	isAdminMode,
	adminModeLocked,
	onSelectAdminMode,
	onAddAttachment,
	onCreateSkill,
	onAddStory,
	onOpenMentionMenu,
	onOpenReferenceMenu,
	onFocusPrompt,
	onMenuOpen,
}: {
	hasDatabases: boolean;
	hasStoryReferences: boolean;
	hasSkills: boolean;
	canCreateSkill: boolean;
	storyMentions: MentionOption[];
	canUseAdminMode: boolean;
	isAdminMode: boolean;
	adminModeLocked: boolean;
	isTrial: boolean;
	onSelectAdminMode: () => void;
	onAddAttachment: () => void;
	onCreateSkill: () => void;
	onAddStory: (mention: MentionOption) => void;
	onOpenMentionMenu: (trigger: string) => void;
	onOpenReferenceMenu: (rootId: string) => void;
	onFocusPrompt: () => void;
	onMenuOpen: () => void;
}) {
	const pendingActionRef = useRef<(() => void) | null>(null);
	const [disconnecting, setDisconnecting] = useState<McpServerStatus | null>(null);

	/** The menu takes focus back while closing, so what an item opens is opened once the menu has closed. */
	const deferUntilClosed = (open: () => void) => {
		pendingActionRef.current = open;
	};

	const restorePromptFocus = () => {
		const runPendingAction = pendingActionRef.current;
		pendingActionRef.current = null;
		if (runPendingAction) {
			runPendingAction();
		} else {
			onFocusPrompt();
		}
	};

	return (
		<>
			<DropdownMenu
				onOpenChange={(open) => {
					if (open) {
						onMenuOpen();
					}
				}}
			>
				<DropdownMenuTrigger asChild>
					<button
						type='button'
						aria-label='Add context'
						className='inline-flex items-center justify-center rounded-full size-7 text-foreground hover:text-foreground hover:bg-accent transition-colors cursor-pointer'
					>
						<Plus className='size-4 transition-transform duration-200 [[data-state=open]_&]:rotate-45' />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent
					side='top'
					align='start'
					collisionPadding={12}
					className='min-w-44'
					onCloseAutoFocus={(e) => {
						e.preventDefault();
						requestAnimationFrame(restorePromptFocus);
					}}
				>
					<DropdownMenuItem onSelect={onAddAttachment}>
						<Paperclip className='size-4' />
						<span>Attach file</span>
					</DropdownMenuItem>
					{!isAdminMode && <McpConnectorsSubmenu onDisconnect={setDisconnecting} />}
					{hasDatabases && (
						<DropdownMenuItem onSelect={() => deferUntilClosed(() => onOpenReferenceMenu(TABLES_ROOT_ID))}>
							<Database className='size-4' />
							<span>Database tables</span>
						</DropdownMenuItem>
					)}
					{hasStoryReferences && (
						<DropdownMenuItem onSelect={() => deferUntilClosed(() => onOpenReferenceMenu(STORIES_ROOT_ID))}>
							<Library className='size-4' />
							<span>Reference stories</span>
						</DropdownMenuItem>
					)}
					{storyMentions.map((mention) => (
						<DropdownMenuItem key={mention.id} onSelect={() => onAddStory(mention)}>
							{mention.icon}
							<span>{mention.label}</span>
						</DropdownMenuItem>
					))}
					{hasSkills && (
						<DropdownMenuItem
							onSelect={() => deferUntilClosed(() => onOpenMentionMenu(SKILL_MENTION_TRIGGER))}
						>
							<PencilRuler className='size-4' />
							<span>Skills</span>
						</DropdownMenuItem>
					)}
					{canCreateSkill && (
						<DropdownMenuItem onSelect={() => deferUntilClosed(onCreateSkill)}>
							<SquarePlus className='size-4' />
							<span>Create a skill</span>
						</DropdownMenuItem>
					)}
					{canUseAdminMode && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								onSelect={onSelectAdminMode}
								disabled={adminModeLocked && isAdminMode}
								title={adminModeLocked && !isAdminMode ? 'Start a new chat in admin mode' : undefined}
							>
								<Shield className='size-4' />
								<span>Admin mode</span>
								{isAdminMode && <Check className='size-4 ml-auto' />}
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<McpDisconnectDialog server={disconnecting} onClose={() => setDisconnecting(null)} />
		</>
	);
}

function buildShortcutPlaceholder({
	hasContext,
	hasSkills,
	hasStoryMode,
}: {
	hasContext: boolean;
	hasSkills: boolean;
	hasStoryMode: boolean;
}): string {
	const shortcuts = [
		hasContext && `${DATABASE_MENTION_TRIGGER} context`,
		hasSkills && `${SKILL_MENTION_TRIGGER} skills`,
		hasStoryMode && `${story.MENTION_TRIGGER} story mode`,
	].filter(Boolean);
	const base = 'Ask anything about your data';
	return shortcuts.length > 0 ? `${base}, ${shortcuts.join(', ')}` : `${base}...`;
}

/** Loads the mention data once the composer has rendered, so its hints show without delaying the first paint. */
function runWhenIdle(callback: () => void): () => void {
	if (typeof window.requestIdleCallback === 'function') {
		const handle = window.requestIdleCallback(callback, { timeout: 2_000 });
		return () => window.cancelIdleCallback(handle);
	}
	const handle = window.setTimeout(callback, 500);
	return () => window.clearTimeout(handle);
}

function RecordingTimer() {
	const [elapsed, setElapsed] = useState(0);

	useEffect(() => {
		const id = setInterval(() => setElapsed((s) => s + 1), 1000);
		return () => clearInterval(id);
	}, []);

	const mins = Math.floor(elapsed / 60);
	const secs = elapsed % 60;

	return (
		<span className='text-xs tabular-nums text-muted-foreground'>
			{mins}:{secs.toString().padStart(2, '0')}
		</span>
	);
}

function MicWarningBanner({ onDismiss }: { onDismiss: () => void }) {
	return (
		<div className='absolute bottom-full right-0 mb-2 w-64 rounded-md border bg-popover p-3 text-popover-foreground shadow-md animate-in fade-in slide-in-from-bottom-2 duration-200'>
			<button
				type='button'
				onClick={onDismiss}
				className='absolute top-1 right-1.5 text-muted-foreground hover:text-foreground text-xs cursor-pointer'
			>
				&times;
			</button>
			<p className='text-sm'>
				Voice input is disabled.{' '}
				<Link
					to='/settings/project/models'
					className='font-medium text-primary underline underline-offset-2 hover:text-primary/80'
				>
					Go to Settings &rarr; Models
				</Link>{' '}
				to enable transcription. Ask your admin.
			</p>
		</div>
	);
}
