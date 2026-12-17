import { useCallback, useContext, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ArrowUp, ChevronDown, ChevronUp, Loader2, Maximize2, MessageCircle, Paperclip, Square, X } from 'lucide-react';
import { IMAGE_ATTACHMENT_ACCEPT } from '@nao/shared/attachments';
import { MAX_CITATIONS_PER_MESSAGE } from '@nao/shared/types';
import { randomUUID } from '@nao/shared/utils';
import type { FormEvent, ReactNode, RefObject } from 'react';
import type { PromptHandle, SelectedMention } from 'prompt-mentions';
import type { UIMessage } from '@nao/backend/chat';

import type { CitationData } from '@nao/shared/types';
import type { ImageUploadData } from '@nao/shared/attachments';
import type { SelectionData } from '@/components/highlight-bubble';
import type { AskQuestion, AskSelection } from '@/stores/ask-bar';
import type { PendingCitation } from '@/stores/chat-pending-citation';
import type { AgentRequestBodyGetter, SubmittedMessage } from '@/hooks/use-agent';
import { ChatInputAnimatedBorder } from '@/components/chat-input-animated-border';
import { ChatInputAttachmentPreview } from '@/components/chat-input-attachment-preview';
import { ChatPrompt } from '@/components/chat-input-prompt';
import { ChatMessagesContent } from '@/components/chat-messages/chat-messages';
import { CitationPillPreview } from '@/components/citation-pill-preview';
import { HighlightBubble } from '@/components/highlight-bubble';
import { Button } from '@/components/ui/button';
import { Conversation, ConversationContent, ConversationScrollButton } from '@/components/ui/conversation';
import { TextShimmer } from '@/components/ui/text-shimmer';
import { AgentProvider, useAgentContext, useAgentMessagesSelector } from '@/contexts/agent.provider';
import { FollowUpFiller, SetChatInputCallbackProvider } from '@/contexts/set-chat-input-callback';
import { SelectionProvider } from '@/contexts/text-selection';
import { useAttachmentUpload } from '@/hooks/use-attachment-upload';
import { ChatIdContext, useChatId } from '@/hooks/use-chat-id';
import { useCitationPills } from '@/hooks/use-citation-pills';
import { useFollowUpNavigation } from '@/hooks/use-follow-up-navigation';
import { useIsPromptMultiline } from '@/hooks/use-is-prompt-multiline';
import { useOpenCitation } from '@/hooks/use-open-citation';
import { capCitationText, isSameCitation, replacePromptText, toContextMentions } from '@/lib/citation-mention';
import { cn } from '@/lib/utils';
import { toAskCitation, useAskRequest } from '@/stores/ask-bar';
import { toMessageCitations } from '@/stores/chat-pending-citation';

type AskSession = {
	chatId: string | null;
	/** What the next message quotes: each Ask on the page or in the answers adds one, as a pill in the input. */
	citations: PendingCitation[];
	pendingMessage?: AskMessage;
	isPanelOpen: boolean;
};

export interface AskMessage {
	text: string;
	citations: CitationData[];
	mentions: SelectedMention[];
	images?: ImageUploadData[];
}

/** A question opens a chat the page creates, or its message is handed on, as to the assistant around an MCP app. */
type AskTarget =
	| {
			/** Creates the chat of a new question and returns its id. */
			onAsk: (citations: CitationData[]) => Promise<string>;
			onSend?: never;
	  }
	| { onSend: (message: AskMessage) => void; onAsk?: never };

const NO_SESSION: AskSession = { chatId: null, citations: [], isPanelOpen: false };
const ASK_ERROR_MESSAGE = "Couldn't ask this question. Try again.";
const DOCUMENTS_DISABLED_REASON = 'Quick questions only take images.';
const ASK_BAR_INSET_PROPERTY = '--ask-bar-inset';

/**
 * A floating input at the bottom of the page: asking opens the conversation in a panel beside the content;
 * folded, the panel becomes a pill above the input. The page decides how the chat of a question is created.
 */
export function AskBar({
	placeholder,
	isInputHidden = false,
	isAsking,
	hasAskFailed,
	resumedQuestion,
	getRequestBody,
	onAsk,
	onSend,
	submitLabel,
	canAttachImages,
	onEnd,
	onChatChange,
	children,
}: AskTarget & {
	placeholder: string;
	isInputHidden?: boolean;
	isAsking: boolean;
	hasAskFailed: boolean;
	/** A question to reopen with its panel open as the bar mounts. */
	resumedQuestion?: AskQuestion;
	/** What the page adds to each message, read as it is sent. */
	getRequestBody?: AgentRequestBodyGetter;
	/** Names the send button, which otherwise shows only an arrow. */
	submitLabel?: string;
	canAttachImages?: boolean;
	onEnd?: () => void;
	/** Told the chat of the open question, or null once there is none. */
	onChatChange?: (chatId: string | null) => void;
	/** Rendered within the agent of the question, to react to its answers. */
	children?: ReactNode;
}) {
	const [session, setSession] = useState<AskSession>(() =>
		resumedQuestion ? { ...resumedQuestion, citations: [], isPanelOpen: true } : NO_SESSION,
	);
	const inputRef = useRef<PromptHandle>(null);
	const request = useAskRequest();
	const requestIdAtMount = useRef(request?.id);
	const isFocusRequested = useRef(false);
	const [highlightId, setHighlightId] = useState<number>();

	const sendMessage = useEffectEvent((text: string) => {
		const message: AskMessage = { text, citations: [], mentions: [] };
		if (session.chatId) {
			setSession((current) => ({ ...current, pendingMessage: message, isPanelOpen: true }));
			return;
		}
		if (onSend) {
			onSend(message);
			return;
		}
		if (isAsking || !onAsk) {
			return;
		}
		onAsk([]).then(
			(chatId) => setSession((current) => ({ ...current, chatId, pendingMessage: message, isPanelOpen: true })),
			() => undefined,
		);
	});

	const cite = (selection: AskSelection) => setSession((current) => withCitation(current, toAskCitation(selection)));

	useEffect(() => {
		if (!request || request.id === requestIdAtMount.current) {
			return;
		}
		const { chatId, selection, message } = request;
		if (message) {
			sendMessage(message);
			return;
		}
		if (chatId) {
			setSession({ chatId, citations: [], isPanelOpen: true });
		} else if (selection) {
			setSession((current) => withCitation(current, toAskCitation(selection)));
		}
		isFocusRequested.current = true;
	}, [request]);

	useEffect(() => {
		onChatChange?.(session.chatId);
		return () => onChatChange?.(null);
	}, [onChatChange, session.chatId]);

	useEffect(() => {
		if (!isFocusRequested.current || isInputHidden) {
			return;
		}
		isFocusRequested.current = false;
		inputRef.current?.focus();
		if (request?.shouldHighlight) {
			setHighlightId(request.id);
		}
	}, [request, isInputHidden]);

	const startSession = async (message: AskMessage) => {
		if (onSend) {
			onSend(message);
			setSession((current) => ({ ...current, citations: [] }));
			return;
		}
		if (!onAsk) {
			return;
		}
		const submittedCitations = session.citations;
		const chatId = await onAsk(message.citations);
		setSession((current) => ({
			...current,
			chatId,
			pendingMessage: message,
			citations: withoutCitations(current.citations, submittedCitations),
			isPanelOpen: true,
		}));
	};
	const setPanelOpen = (isPanelOpen: boolean) => setSession((current) => ({ ...current, isPanelOpen }));
	const removeCitation = (id: string) =>
		setSession((current) => ({
			...current,
			citations: current.citations.filter((citation) => citation.id !== id),
		}));
	const clearCitations = () => setSession((current) => ({ ...current, citations: [] }));
	const endSession = () => {
		onEnd?.();
		setSession(NO_SESSION);
	};
	const citationControls = {
		citations: session.citations,
		onRemoveCitation: removeCitation,
		onCitationsSent: clearCitations,
	};

	if (!session.chatId) {
		return (
			<FloatingBar isHidden={isInputHidden}>
				<AskInput
					promptRef={inputRef}
					placeholder={placeholder}
					citations={session.citations}
					isSending={isAsking}
					highlightId={highlightId}
					error={hasAskFailed ? ASK_ERROR_MESSAGE : undefined}
					submitLabel={submitLabel}
					canAttachImages={canAttachImages}
					prefill={
						request?.prefill && request.id !== requestIdAtMount.current
							? { id: request.id, text: request.prefill }
							: undefined
					}
					onRemoveCitation={removeCitation}
					onSubmit={startSession}
				/>
			</FloatingBar>
		);
	}

	return (
		<ChatIdContext.Provider value={session.chatId}>
			<SetChatInputCallbackProvider>
				<AgentProvider disableNavigation getRequestBody={getRequestBody}>
					<PendingMessageSender
						message={session.pendingMessage}
						onSent={() => setSession((current) => ({ ...current, pendingMessage: undefined }))}
					/>
					{children}
					{session.isPanelOpen ? (
						<AskPanel
							{...citationControls}
							placeholder={placeholder}
							highlightId={highlightId}
							onCite={cite}
							onCollapse={() => setPanelOpen(false)}
							onClose={endSession}
						/>
					) : (
						<FloatingBar isHidden={isInputHidden}>
							<AskStatus onOpen={() => setPanelOpen(true)} onClose={endSession} />
							<SessionInput
								{...citationControls}
								promptRef={inputRef}
								placeholder={placeholder}
								highlightId={highlightId}
							/>
						</FloatingBar>
					)}
				</AgentProvider>
			</SetChatInputCallbackProvider>
		</ChatIdContext.Provider>
	);
}

function FloatingBar({ isHidden, children }: { isHidden: boolean; children: ReactNode }) {
	const barRef = useAskBarInset();
	return (
		<div
			ref={barRef}
			data-selection-ignore
			className={cn(
				'pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center p-4',
				isHidden && 'hidden',
			)}
		>
			<div className='pointer-events-auto flex w-full max-w-2xl flex-col items-center gap-2'>{children}</div>
		</div>
	);
}

/**
 * Publishes the height of the bar as `--ask-bar-inset` on its container, so the content beside it can scroll
 * out from under the bar however tall its citations, input or status make it.
 */
function useAskBarInset() {
	const barRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const bar = barRef.current;
		const container = bar?.parentElement;
		if (!bar || !container) {
			return;
		}
		const observer = new ResizeObserver(() => {
			container.style.setProperty(ASK_BAR_INSET_PROPERTY, `${bar.offsetHeight}px`);
		});
		observer.observe(bar);
		return () => {
			observer.disconnect();
			container.style.removeProperty(ASK_BAR_INSET_PROPERTY);
		};
	}, []);

	return barRef;
}

/** Sends the first message once the new conversation is mounted. */
export function PendingMessageSender({ message, onSent }: { message?: SubmittedMessage; onSent: () => void }) {
	const { queueOrSendMessage, setMentions } = useAgentContext();
	const sentMessage = useRef<SubmittedMessage | null>(null);

	useEffect(() => {
		if (!message || sentMessage.current === message) {
			return;
		}
		sentMessage.current = message;
		onSent();
		setMentions(message.mentions);
		void queueOrSendMessage({ ...message, citations: nonEmpty(message.citations) });
	}, [message, onSent, queueOrSendMessage, setMentions]);

	return null;
}

/** The folded panel: the agent at work, then the answers ready to read, as a pill above the input. */
function AskStatus({ onOpen, onClose }: { onOpen: () => void; onClose: () => void }) {
	const { isRunning } = useAgentContext();
	const questionCount = useAgentMessagesSelector(countQuestions);
	if (questionCount === 0) {
		return null;
	}

	return (
		<div className='flex items-center gap-1 rounded-full border bg-background py-0.5 pl-3 pr-1 text-xs text-muted-foreground'>
			<button type='button' onClick={onOpen} className='flex items-center gap-1.5 hover:text-foreground'>
				{isRunning ? (
					<TextShimmer showLogo />
				) : (
					<>
						<MessageCircle className='size-3.5 overflow-visible' strokeWidth={2.25} />
						<span>{questionCount === 1 ? 'Answer ready · Show' : `${questionCount} answers · Show`}</span>
						<ChevronUp className='size-3.5' strokeWidth={2.25} />
					</>
				)}
			</button>
			<Button
				variant='ghost'
				size='icon-xs'
				className='rounded-full'
				onClick={onClose}
				aria-label='End this question'
			>
				<X />
			</Button>
		</div>
	);
}

interface CitationControls {
	citations: PendingCitation[];
	onRemoveCitation: (id: string) => void;
	onCitationsSent: () => void;
}

function SessionInput({
	promptRef,
	placeholder,
	citations,
	highlightId,
	onRemoveCitation,
	onCitationsSent,
}: CitationControls & {
	promptRef: RefObject<PromptHandle | null>;
	placeholder: string;
	highlightId?: number;
}) {
	const { isRunning } = useAgentContext();
	const send = useSendWithCitations(onCitationsSent);
	return (
		<AskInput
			promptRef={promptRef}
			placeholder={placeholder}
			citations={citations}
			isSending={isRunning}
			highlightId={highlightId}
			onRemoveCitation={onRemoveCitation}
			onSubmit={send}
		/>
	);
}

/** A follow-up quotes the citations added since the last message, then the input starts without any. */
function useSendWithCitations(onCitationsSent: () => void) {
	const { queueOrSendMessage, setMentions } = useAgentContext();
	return ({ text, citations, mentions, images }: AskMessage) => {
		setMentions(mentions);
		void queueOrSendMessage({ text, images, citations: nonEmpty(citations) });
		onCitationsSent();
	};
}

/**
 * The whole quick question beside the content, rendered like any chat, with its own input.
 * Text selected in its answers can be asked about too, like text on the page.
 */
function AskPanel({
	placeholder,
	citations,
	onRemoveCitation,
	onCitationsSent,
	highlightId,
	onCite,
	onCollapse,
	onClose,
}: CitationControls & {
	placeholder: string;
	highlightId?: number;
	onCite: (selection: AskSelection) => void;
	onCollapse: () => void;
	onClose: () => void;
}) {
	const panelInputRef = useRef<PromptHandle>(null);
	const { isRunning } = useAgentContext();
	const send = useSendWithCitations(onCitationsSent);

	useEffect(() => {
		panelInputRef.current?.focus();
	}, [highlightId]);

	return (
		<AskPanelFrame onCollapse={onCollapse} onClose={onClose}>
			<SelectionProvider>
				<HighlightBubble onAsk={({ text }: SelectionData) => onCite({ text })} />
				<Conversation className='min-h-0'>
					<ConversationContent className='gap-0 px-4 py-3 md:px-4 md:py-3'>
						<ChatMessagesContent />
					</ConversationContent>
					<ConversationScrollButton />
				</Conversation>
				<div className='border-t p-3' data-selection-ignore>
					<AskInput
						promptRef={panelInputRef}
						placeholder={placeholder}
						citations={citations}
						isSending={isRunning}
						highlightId={highlightId}
						fillsFromFollowUps
						onRemoveCitation={onRemoveCitation}
						onSubmit={send}
					/>
				</div>
			</SelectionProvider>
		</AskPanelFrame>
	);
}

/** The panel beside the content, headed by its controls. The page's own selection leaves it out. */
function AskPanelFrame({
	onCollapse,
	onClose,
	children,
}: {
	onCollapse?: () => void;
	onClose: () => void;
	children: ReactNode;
}) {
	return (
		<aside
			data-selection-ignore
			className='absolute inset-y-3 right-3 z-30 flex w-[min(420px,calc(100%-1.5rem))] flex-col overflow-hidden rounded-2xl border bg-background shadow-xl'
		>
			<AskPanelHeader onCollapse={onCollapse} onClose={onClose} />
			{children}
		</aside>
	);
}

/** Lets the user read the quick question as a full chat, fold it back into the pill, or end it. */
function AskPanelHeader({ onCollapse, onClose }: { onCollapse?: () => void; onClose: () => void }) {
	const chatId = useChatId();
	const navigate = useNavigate();

	return (
		<div className='flex items-center gap-2 border-b px-4 py-2.5'>
			<MessageCircle className='size-4 text-muted-foreground' strokeWidth={2.25} />
			<span className='text-sm font-medium'>Quick question</span>
			<div className='ml-auto flex items-center gap-0.5'>
				{chatId && (
					<Button
						variant='ghost'
						size='icon-xs'
						className='rounded-full'
						onClick={() => navigate({ to: '/$chatId', params: { chatId } })}
						aria-label='Open as a chat'
					>
						<Maximize2 />
					</Button>
				)}
				{onCollapse && (
					<Button
						variant='ghost'
						size='icon-xs'
						className='rounded-full'
						onClick={onCollapse}
						aria-label='Fold the answers'
					>
						<ChevronDown />
					</Button>
				)}
				<Button
					variant='ghost'
					size='icon-xs'
					className='rounded-full'
					onClick={onClose}
					aria-label='End this question'
				>
					<X />
				</Button>
			</div>
		</div>
	);
}

export function AskInput({
	promptRef,
	placeholder,
	citations,
	isSending,
	highlightId,
	fillsFromFollowUps = false,
	error,
	submitLabel,
	canAttachImages = true,
	prefill,
	onRemoveCitation,
	onSubmit,
	onStop,
}: {
	promptRef: RefObject<PromptHandle | null>;
	placeholder: string;
	citations: PendingCitation[];
	isSending: boolean;
	/** Each id newer than the one at mount draws the border in again, as the chat input does, to show where to type. */
	highlightId?: number;
	/** Follow-up suggestions of the conversation fill the input, as they do in a chat. */
	fillsFromFollowUps?: boolean;
	error?: string;
	submitLabel?: string;
	canAttachImages?: boolean;
	/** Each new id writes its text into the input, replacing what was typed. */
	prefill?: { id: number; text: string };
	onRemoveCitation: (id: string) => void;
	/** The input keeps the text when the submit fails, so the question can be sent again. */
	onSubmit: (message: AskMessage) => void | Promise<void>;
	/** Turns the send button into a stop button while the answer is being written. */
	onStop?: () => void;
}) {
	const formRef = useRef<HTMLFormElement>(null);
	const [value, setValue] = useState('');
	const [highlightIdAtMount] = useState(highlightId);
	const citationPills = useCitationPills({
		promptRef,
		containerRef: formRef,
		citations,
		onRemove: onRemoveCitation,
	});
	const attachmentUpload = useAttachmentUpload({
		documentsEnabled: false,
		documentsDisabledReason: DOCUMENTS_DISABLED_REASON,
		maxDocumentSizeMb: 0,
	});
	const hasText = value.trim().length > 0;
	const canSend =
		(hasText || attachmentUpload.hasAttachments) && !attachmentUpload.isPreparing && !attachmentUpload.hasErrors;
	const isMultiline = useIsPromptMultiline(formRef);
	const openCitation = useOpenCitation();
	const findCitation = useCallback((id: string) => citations.find((citation) => citation.id === id), [citations]);

	const submit = (event?: FormEvent) => {
		event?.preventDefault();
		if (!canSend || isSending) {
			return;
		}
		const mentions = toContextMentions(promptRef.current?.getMentions() ?? []);
		const { images } = attachmentUpload.getPayload();
		Promise.resolve(onSubmit({ ...toMessageCitations(citations, value.trim()), mentions, images }))
			.then(() => {
				promptRef.current?.clear();
				setValue('');
				attachmentUpload.clearAttachments();
			})
			.catch(() => undefined);
	};

	const fill = useCallback(
		(text: string) => {
			const prompt = promptRef.current;
			if (!prompt) {
				return;
			}
			replacePromptText(prompt, text, citationPills.options);
			setValue(prompt.getValue());
		},
		[promptRef, citationPills.options],
	);
	const filledPrefillId = useRef<number>(undefined);
	useEffect(() => {
		if (prefill && prefill.id !== filledPrefillId.current) {
			filledPrefillId.current = prefill.id;
			fill(prefill.text);
		}
	}, [prefill, fill]);
	const chatId = useContext(ChatIdContext);
	const selectFollowUp = useFollowUpNavigation({
		chatId,
		prompt: value,
		enabled: fillsFromFollowUps,
		onSelect: fill,
	});

	return (
		<form
			ref={formRef}
			onSubmit={submit}
			onKeyDown={selectFollowUp}
			onPaste={(event) => attachmentUpload.handlePaste(event.nativeEvent)}
			className={cn(
				'relative flex w-full flex-col bg-background p-2 pl-3 shadow-lg',
				citations.length > 0 ||
					isMultiline ||
					attachmentUpload.attachments.length > 0 ||
					!!attachmentUpload.rejection
					? 'rounded-2xl'
					: 'rounded-full',
			)}
		>
			<ChatInputAnimatedBorder key={highlightId} isStatic isDrawnIn={highlightId !== highlightIdAtMount} />
			{fillsFromFollowUps && <FollowUpFiller onFill={fill} />}
			<CitationPillPreview containerRef={formRef} findCitation={findCitation} onOpen={openCitation} />
			<ChatInputAttachmentPreview
				attachments={attachmentUpload.attachments}
				rejection={attachmentUpload.rejection}
				compact
				onRemove={attachmentUpload.removeAttachment}
			/>
			<div className='flex min-w-0 flex-1 items-end gap-2'>
				<ChatPrompt
					promptRef={promptRef}
					placeholder={placeholder}
					compact
					storyCreationEnabled={false}
					citationOptions={citationPills.options}
					onChange={(nextValue) => setValue(nextValue)}
					onEnter={() => submit()}
					onMentionDeleted={citationPills.handleMentionDeleted}
				/>
				<input
					ref={attachmentUpload.fileInputRef}
					type='file'
					accept={IMAGE_ATTACHMENT_ACCEPT}
					multiple
					className='hidden'
					onChange={attachmentUpload.handleFileInputChange}
				/>
				{canAttachImages && (
					<Button
						type='button'
						variant='ghost'
						size='icon-sm'
						className='mb-0.75 shrink-0 rounded-full text-muted-foreground hover:text-foreground'
						onClick={attachmentUpload.openFilePicker}
						aria-label='Attach images'
					>
						<Paperclip />
					</Button>
				)}
				{isSending && onStop ? (
					<Button
						type='button'
						size='icon-sm'
						className='mb-0.75 shrink-0 rounded-full'
						onClick={onStop}
						aria-label='Stop'
					>
						<Square className='fill-current' />
					</Button>
				) : (
					<Button
						type='submit'
						size={submitLabel ? 'sm' : 'icon-sm'}
						className={cn('mb-0.75 shrink-0 rounded-full', !canSend && 'opacity-50')}
						disabled={!canSend || isSending}
						aria-label={submitLabel ?? 'Send'}
					>
						{isSending ? <Loader2 className='animate-spin' /> : <ArrowUp />}
						{submitLabel}
					</Button>
				)}
			</div>
			{error && (
				<p role='alert' className='px-2 pt-1 text-xs text-destructive'>
					{error}
				</p>
			)}
		</form>
	);
}

/** Messages carried over from another chat are left out: the user never wrote them here. */
function countQuestions(messages: UIMessage[]): number {
	return messages.filter((message) => message.role === 'user' && !message.isForked).length;
}

function withCitation(session: AskSession, incoming: CitationData): AskSession {
	const citation = capCitationText(incoming);
	const isDuplicate = session.citations.some((cited) => isSameCitation(cited, citation));
	if (isDuplicate || session.citations.length >= MAX_CITATIONS_PER_MESSAGE) {
		return session;
	}
	return { ...session, citations: [...session.citations, { ...citation, id: randomUUID() }] };
}

function withoutCitations(citations: PendingCitation[], removed: PendingCitation[]): PendingCitation[] {
	const removedIds = new Set(removed.map((citation) => citation.id));
	return citations.filter((citation) => !removedIds.has(citation.id));
}

function nonEmpty(citations: CitationData[] | undefined): CitationData[] | undefined {
	return citations && citations.length > 0 ? citations : undefined;
}
