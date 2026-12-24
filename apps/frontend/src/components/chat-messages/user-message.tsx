import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { Pencil, Check, Copy, RotateCcw, ChevronLeft, ChevronRight, FilePlus } from 'lucide-react';
import { Message } from 'prompt-mentions';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { createPortal } from 'react-dom';
import { getStoryIdFromMentionId, quoteCitationTokens } from '@nao/shared';
import { getImageIdFromUrl } from '@nao/shared/attachments';
import type { UIMessage } from '@nao/backend/chat';
import type { CitationData } from '@nao/shared/types';
import type { MessageMentionConfig, MentionOption, PromptTheme } from 'prompt-mentions';
import type { ResolvedStory } from '@/hooks/use-mentioned-stories';
import { cn } from '@/lib/utils';
import { useAgentActions, useAgentRunning, useOptionalAgentActions } from '@/contexts/agent.provider';
import { AddImageToStoryMenu } from '@/components/add-image-to-story-menu';
import { useEditableChatStories } from '@/hooks/use-mentioned-stories';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { useIsEditingMessage } from '@/hooks/use-is-editing-message-store';
import { useClickOutside } from '@/hooks/use-click-outside';
import { ChatInputInline } from '@/components/chat-input';
import { FileChip } from '@/components/file-chip';
import { ImageLightbox } from '@/components/image-lightbox';
import { getAttachmentRevealTargetId, getMessageText, getMessageImages, getMessageDocuments } from '@/lib/ai';
import { parseChatMessageCitation } from '@/lib/chat-messages-citation-parser';
import { CITATION_MENTION_TRIGGER, placeCitationsInline, toSentCitationOptions } from '@/lib/citation-mention';
import { useOpenCitation } from '@/hooks/use-open-citation';
import { CitationPillPreview } from '@/components/citation-pill-preview';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { useTimeAgo } from '@/hooks/use-time-ago';
import { editedMessageIdStore } from '@/stores/chat-edited-message';
import { trpc } from '@/main';
import { customStoryMentionOption, storyMentionOption } from '@/components/chat-input-prompt';
import { useConnectorMentionOptions } from '@/hooks/use-connector-mention-options';
import { useMentionedStoryOptions, useReferenceMentionMenu } from '@/hooks/use-reference-mention-menu';
import DiscordIcon from '@/components/icons/discord.svg';
import MattermostIcon from '@/components/icons/mattermost.svg';
import SlackIcon from '@/components/icons/slack.svg';
import TeamsIcon from '@/components/icons/microsoft-teams.svg';
import McpIcon from '@/components/icons/model-context-protocol.svg';
import TelegramIcon from '@/components/icons/telegram.svg';
import WhatsAppIcon from '@/components/icons/whatsapp.svg';

const messageTheme: PromptTheme = {
	backgroundColor: 'transparent',
	color: 'var(--color-foreground)',
	fontSize: '16px',
	fontFamily: 'inherit',
	borderColor: 'transparent',
	focusBorderColor: 'transparent',
	focusBoxShadow: 'none',
	padding: '0',
	minHeight: 'auto',
};

const MESSAGE_SOURCES = {
	slack: { icon: <SlackIcon className='size-3.5' />, label: 'sent in Slack' },
	teams: { icon: <TeamsIcon className='size-4' />, label: 'sent in Teams' },
	telegram: { icon: <TelegramIcon className='size-4' />, label: 'sent in Telegram' },
	mattermost: { icon: <MattermostIcon className='size-4' />, label: 'sent in Mattermost' },
	discord: { icon: <DiscordIcon className='size-4' />, label: 'sent in Discord' },
	whatsapp: { icon: <WhatsAppIcon className='size-4' />, label: 'sent in WhatsApp' },
	mcp: { icon: <McpIcon className='size-4' />, label: 'sent via MCP' },
} as const;

function MessageSourceBadge({ source }: { source: UIMessage['source'] }) {
	const config = source ? MESSAGE_SOURCES[source as keyof typeof MESSAGE_SOURCES] : null;
	if (!config) {
		return null;
	}

	return (
		<span className='flex items-center justify-end gap-1 text-xs text-muted-foreground mb-2'>
			{config.icon}
			{config.label}
		</span>
	);
}

const EMPTY_MENTION_CONFIGS: MessageMentionConfig[] = [];
const STORY_MENTION_OPTIONS: MentionOption[] = [storyMentionOption, customStoryMentionOption];

function useMentionConfigs(text: string): MessageMentionConfig[] {
	const hasAtMention = text.includes('@');
	const hasSlashMention = text.includes('/');
	const hasHashMention = text.includes('#');
	const hasAnyMention = hasAtMention || hasSlashMention || hasHashMention;

	const project = useQuery({ ...trpc.project.getCurrent.queryOptions(), enabled: hasSlashMention });
	const hasProject = hasSlashMention && project.data != null;
	const skillsQuery = useQuery({ ...trpc.skill.list.queryOptions(), enabled: hasProject });
	const skills = hasProject ? skillsQuery.data : undefined;
	const { searchOptions } = useReferenceMentionMenu({ enabled: hasAtMention });
	const mentionedStoryOptions = useMentionedStoryOptions(text, searchOptions, hasAtMention);
	const { connectors } = useConnectorMentionOptions(hasAtMention);
	const referenceOptions = useMemo(
		() => (hasAtMention ? [...searchOptions, ...mentionedStoryOptions, ...connectors] : []),
		[hasAtMention, searchOptions, mentionedStoryOptions, connectors],
	);

	return useMemo(() => {
		if (!hasAnyMention) {
			return EMPTY_MENTION_CONFIGS;
		}
		const skillOptions: MentionOption[] = (skills ?? []).map((skill) => ({
			id: skill.name,
			label: skill.name,
		}));

		return [
			{ trigger: '@', options: referenceOptions },
			{ trigger: '/', options: skillOptions, showTrigger: true },
			{ trigger: '#', options: STORY_MENTION_OPTIONS },
		];
	}, [hasAnyMention, referenceOptions, skills]);
}

function useOpenMentionedStory() {
	const navigate = useNavigate();
	return (mention: { id: string }) => {
		const storyId = getStoryIdFromMentionId(mention.id);
		if (storyId) {
			navigate({ to: '/stories/$storyId', params: { storyId } });
		}
	};
}

function useMentionClick(citations: CitationData[]) {
	const openMentionedStory = useOpenMentionedStory();
	const openCitation = useOpenCitation();
	return (mention: { id: string; trigger: string }) => {
		const citation = citations[Number(mention.id) - 1];
		if (mention.trigger === CITATION_MENTION_TRIGGER && citation) {
			openCitation(citation);
			return;
		}
		openMentionedStory(mention);
	};
}

export const UserMessageBubble = memo(({ message }: { message: UIMessage }) => {
	const rawText = useMemo(() => getMessageText(message), [message]);
	const images = useMemo(() => getMessageImages(message), [message]);
	const documents = useMemo(() => getMessageDocuments(message), [message]);
	const mentionConfigs = useMentionConfigs(rawText);
	const agent = useOptionalAgentActions();
	const targetStories = useEditableChatStories(images.length > 0 && Boolean(agent && !agent.isReadonly));
	const [lightboxImage, setLightboxImage] = useState<MessageImage | null>(null);
	const closeLightbox = useCallback(() => setLightboxImage(null), []);
	const lightboxImageId = lightboxImage && getImageIdFromUrl(lightboxImage.url);

	const legacyCitation = useMemo(() => parseChatMessageCitation(rawText), [rawText]);
	const citations = useMemo(
		() => message.citations ?? (legacyCitation ? [legacyCitation] : []),
		[message.citations, legacyCitation],
	);
	const displayText = placeCitationsInline(legacyCitation ? legacyCitation.question : rawText, citations.length);
	const messageMentionConfigs = useMemo(() => {
		if (citations.length === 0 && mentionConfigs.length === 0) {
			return EMPTY_MENTION_CONFIGS;
		}
		if (citations.length === 0) {
			return mentionConfigs;
		}
		return [
			...mentionConfigs,
			{ trigger: CITATION_MENTION_TRIGGER, options: toSentCitationOptions(citations, displayText) },
		];
	}, [mentionConfigs, citations, displayText]);
	const handleMentionClick = useMentionClick(citations);
	const messageRef = useRef<HTMLDivElement>(null);
	const findSentCitation = useCallback((id: string) => citations[Number(id) - 1], [citations]);

	return (
		<div className='rounded-2xl px-3 py-2 bg-panel text-card-foreground ml-auto max-w-xl animate-rise'>
			<MessageSourceBadge source={message.source} />
			{images.length > 0 && (
				<div className='flex gap-2 flex-wrap mb-2'>
					{images.map((img, idx) => (
						<MessageImageThumbnail
							key={idx}
							image={img}
							replayTargetId={getAttachmentRevealTargetId(message.id, 'image', idx)}
							targetStories={targetStories}
							onOpen={() => setLightboxImage(img)}
						/>
					))}
				</div>
			)}
			{documents.length > 0 && (
				<div className='flex gap-1.5 flex-wrap mb-2 justify-end'>
					{documents.map((document, index) => (
						<span
							key={document.path}
							className='flex'
							data-replay-target-id={getAttachmentRevealTargetId(message.id, 'document', index)}
						>
							<FileChip path={document.path} label={document.filename} />
						</span>
					))}
				</div>
			)}
			{displayText && (
				<div ref={messageRef}>
					<CitationPillPreview containerRef={messageRef} findCitation={findSentCitation} />
					<Message
						value={displayText}
						mentionConfigs={messageMentionConfigs}
						theme={messageTheme}
						className='flex items-center justify-end'
						onMentionClick={handleMentionClick}
					/>
				</div>
			)}
			{lightboxImage &&
				createPortal(
					<ImageLightbox
						src={lightboxImage.url}
						onClose={closeLightbox}
						actions={
							lightboxImageId &&
							targetStories.length > 0 && (
								<AddImageToStoryMenu
									imageId={lightboxImageId}
									stories={targetStories}
									onAdded={closeLightbox}
								>
									<button
										type='button'
										className='h-9 px-3 rounded-full bg-white/10 hover:bg-white/20 text-white text-sm flex items-center gap-1.5 transition-colors cursor-pointer'
									>
										<FilePlus className='size-4' />
										Add to story
									</button>
								</AddImageToStoryMenu>
							)
						}
					/>,
					document.body,
				)}
		</div>
	);
});

type MessageImage = ReturnType<typeof getMessageImages>[number];

function MessageImageThumbnail({
	image,
	replayTargetId,
	targetStories,
	onOpen,
}: {
	image: MessageImage;
	replayTargetId: string;
	targetStories: ResolvedStory[];
	onOpen: () => void;
}) {
	const imageId = getImageIdFromUrl(image.url);
	return (
		<div className='group/image relative'>
			<button type='button' onClick={onOpen} className='cursor-pointer' data-replay-target-id={replayTargetId}>
				<img src={image.url} alt='' className='max-w-48 max-h-48 rounded-lg object-cover' />
			</button>
			{imageId && targetStories.length > 0 && (
				<AddImageToStoryMenu imageId={imageId} stories={targetStories}>
					<Button
						variant='ghost-muted'
						size='icon-xs'
						className='group/add-to-story absolute top-1.5 right-1.5 rounded-full bg-panel hover:bg-background dark:hover:bg-background opacity-0 transition-opacity duration-150 group-hover/image:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100'
						title='Add to story'
						aria-label='Add to story'
					>
						<FilePlus
							className='size-3 text-muted-foreground/70 group-hover/add-to-story:text-foreground'
							strokeWidth={2.25}
						/>
					</Button>
				</AddImageToStoryMenu>
			)}
		</div>
	);
}

export const UserMessage = memo(({ message }: { message: UIMessage }) => {
	const { editMessage, resendMessage, switchMessageVersion } = useAgentActions();
	const isRunning = useAgentRunning();
	const { isCopied, copy } = useCopyToClipboard();
	const isEditing = useIsEditingMessage(message.id);
	const editContainerRef = useRef<HTMLDivElement>(null);
	const text = useMemo(() => getMessageText(message), [message]);
	const citations = message.citations;
	const editableText = useMemo(() => placeCitationsInline(text, citations?.length ?? 0), [text, citations]);

	useClickOutside(
		{
			containerRef: editContainerRef,
			enabled: isEditing,
			onClickOutside: () => editedMessageIdStore.setEditingId(undefined),
		},
		[isEditing],
	);

	if (isEditing) {
		return (
			<div ref={editContainerRef}>
				<ChatInputInline
					initialText={editableText}
					initialCitations={citations}
					className='p-0 **:data-[slot=input-group]:shadow-none!'
					onCancel={() => editedMessageIdStore.setEditingId(undefined)}
					onSubmitMessage={async ({ text: nextText, images, documents, citations: nextCitations }) => {
						editedMessageIdStore.setEditingId(undefined);
						await editMessage({
							messageId: message.id,
							text: nextText,
							images,
							documents,
							citations: nextCitations,
						});
					}}
				/>
			</div>
		);
	}

	return (
		<div className='group flex flex-col gap-2 items-end w-full'>
			<UserMessageBubble message={message} />

			<div className='flex items-center gap-1'>
				<div
					className={cn(
						'flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity duration-200',
						isRunning && 'group-last:opacity-0 invisible',
					)}
				>
					{message.createdAt && <MessageTimestamp createdAt={message.createdAt} />}
					<SimpleTooltip content='Resend'>
						<Button
							variant='ghost-muted'
							size='icon-sm'
							className='hover:rounded-full'
							aria-label='Resend'
							disabled={isRunning}
							onClick={() => resendMessage({ messageId: message.id })}
						>
							<RotateCcw />
						</Button>
					</SimpleTooltip>
					<SimpleTooltip content='Edit'>
						<Button
							variant='ghost-muted'
							size='icon-sm'
							className='hover:rounded-full'
							aria-label='Edit'
							onClick={() => editedMessageIdStore.setEditingId(message.id)}
						>
							<Pencil />
						</Button>
					</SimpleTooltip>
					<SimpleTooltip content='Copy'>
						<Button
							variant='ghost-muted'
							size='icon-sm'
							className='hover:rounded-full'
							aria-label='Copy'
							onClick={() => copy(quoteCitationTokens(getMessageText(message), message.citations ?? []))}
						>
							{isCopied ? <Check className='size-4' /> : <Copy />}
						</Button>
					</SimpleTooltip>
				</div>

				{message.versionInfo && message.versionInfo.totalVersions > 1 && (
					<MessageVersionNav
						versionInfo={message.versionInfo}
						disabled={isRunning}
						onSwitch={(messageId) => switchMessageVersion({ messageId })}
					/>
				)}
			</div>
		</div>
	);
});

function MessageTimestamp({ createdAt }: { createdAt: number }) {
	const { humanReadable } = useTimeAgo(createdAt);
	return (
		<SimpleTooltip content={new Date(createdAt).toLocaleString()}>
			<span className='px-1 text-xs text-muted-foreground cursor-default select-none'>{humanReadable}</span>
		</SimpleTooltip>
	);
}

function MessageVersionNav({
	versionInfo,
	disabled,
	onSwitch,
}: {
	versionInfo: NonNullable<UIMessage['versionInfo']>;
	disabled: boolean;
	onSwitch: (messageId: string) => void;
}) {
	const { currentVersion, totalVersions, versionIds } = versionInfo;
	const goToPrevious = () => onSwitch(versionIds[currentVersion - 2]);
	const goToNext = () => onSwitch(versionIds[currentVersion]);

	return (
		<div className='flex items-center text-xs text-muted-foreground'>
			<Button
				variant='ghost-muted'
				size='icon-sm'
				className='hover:rounded-full size-6'
				aria-label='Previous version'
				disabled={disabled || currentVersion <= 1}
				onClick={goToPrevious}
			>
				<ChevronLeft />
			</Button>
			<span className='tabular-nums select-none'>
				{currentVersion}/{totalVersions}
			</span>
			<Button
				variant='ghost-muted'
				size='icon-sm'
				className='hover:rounded-full size-6'
				aria-label='Next version'
				disabled={disabled || currentVersion >= totalVersions}
				onClick={goToNext}
			>
				<ChevronRight />
			</Button>
		</div>
	);
}
