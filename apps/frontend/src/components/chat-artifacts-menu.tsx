import { AtSign, ChevronDown, Layers, Table2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import type { ChatPanelSection } from '@nao/shared/types';
import type { TightestBudget } from '@/hooks/use-tightest-budget';
import type { ChatArtifacts, FileArtifact, QueryArtifact } from '@/lib/chat-artifacts';
import type { StorySummary } from '@/lib/story.utils';
import type { ResolvedStory } from '@/hooks/use-mentioned-stories';

import { AttachmentFileIcon } from '@/components/attachment-file-icon';
import { ConversationCostPanelWarning } from '@/components/chat-input-conversation-cost-warning';
import { ChatPanelSectionsMenu } from '@/components/chat-panel-sections-menu';
import { LazyAttachmentViewer } from '@/components/side-panel/lazy-attachment-viewer';
import { useOpenStoryInSidePanel } from '@/components/side-panel/open-story-in-side-panel';
import { LazyStoryViewer } from '@/components/side-panel/lazy-story-viewer';
import { Button } from '@/components/ui/button';
import { ContextWindowBar } from '@/components/ui/chat-input-context-window-ring';
import { SearchField } from '@/components/ui/search-field';
import { UsageBar } from '@/components/ui/usage-bar';
import StoryIcon from '@/components/ui/story-icon';
import { useAgentActions, useAgentMessagesSelector } from '@/contexts/agent.provider';
import { useSidePanelActions } from '@/contexts/side-panel';
import { useChatContextUsage } from '@/hooks/use-chat-context-usage';
import { useChatStories } from '@/hooks/use-chat-stories';
import { useOpenMentionedStory, useMentionedStories } from '@/hooks/use-mentioned-stories';
import { useTightestBudget } from '@/hooks/use-tightest-budget';
import { useToolCallDensity } from '@/hooks/use-tool-call-density';
import { useChatPanelSections } from '@/hooks/use-user-preferences';
import { areChatArtifactsEqual, collectChatArtifacts, countChatArtifacts } from '@/lib/chat-artifacts';
import { formatUsd } from '@/lib/member-budget';
import { revealToolCall } from '@/lib/tool-call-reveal';
import { cn } from '@/lib/utils';

/** Mirrors `max-w-3xl` on the conversation column. */
const CHAT_COLUMN_MAX_WIDTH = 768;
/** Mirrors `w-72` on the panel. */
const PANEL_WIDTH = 288;
/** Right offset of the panel plus the breathing room kept from the chat column. */
const PANEL_HORIZONTAL_MARGIN = 32;
/** Past this many queries, the section starts collapsed and offers a search. */
const QUERY_SEARCH_THRESHOLD = 4;

interface ContextUsage {
	tokensUsed: number;
	contextWindow: number;
}

interface ChatArtifactsMenuProps {
	chatId: string;
	chatColumn?: HTMLElement | null;
	panelClassName?: string;
	labelClassName?: string;
}

/**
 * Overview of the conversation: its stories, queries and files, and how full its context window is.
 * The user picks and orders the sections in their settings or by right-clicking the overview. The panel
 * stays docked beside the chat whenever the column leaves room for it; otherwise it collapses to a header
 * pill the user can expand on demand.
 * The panel is absolutely positioned, so the header rendering the menu must be positioned.
 */
export function ChatArtifactsMenu({ chatId, chatColumn, panelClassName, labelClassName }: ChatArtifactsMenuProps) {
	const sections = useVisibleSections();
	const { open: openSidePanel } = useSidePanelActions();
	const messageArtifacts = useAgentMessagesSelector(collectChatArtifacts, areChatArtifactsEqual);
	const { isReadonly } = useAgentActions();
	const stories = useChatStories(chatId, messageArtifacts.stories, !isReadonly);
	const artifacts = useMemo(() => ({ ...messageArtifacts, stories }), [messageArtifacts, stories]);
	const { contextUsage } = useChatContextUsage();
	const mentionedStories = useMentionedStories(chatId, artifacts.mentionedStories);
	const openMentionedStory = useOpenMentionedStory(useOpenStoryInSidePanel());
	const showsStories = sections.includes('stories');
	const shownContextUsage =
		sections.includes('contextWindow') && contextUsage?.contextWindow != null
			? { tokensUsed: contextUsage.tokensUsed, contextWindow: contextUsage.contextWindow }
			: null;
	const shownBudget = useTightestBudget(sections.includes('budget'));
	const count = countChatArtifacts(artifacts, sections) + (showsStories ? mentionedStories.length : 0);
	const isDocked = useHasRoomBesideChat(chatColumn);
	const showsCostWarning =
		isDocked &&
		sections.length > 0 &&
		contextUsage != null &&
		contextUsage.cost.tier > 0 &&
		contextUsage.cost.costUsd !== null;
	const hasContent = count > 0 || !!shownContextUsage || !!shownBudget || showsCostWarning;
	const [isExpanded, setIsExpanded] = useState(false);
	const [isSectionsMenuOpen, setIsSectionsMenuOpen] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const isOpen = isDocked || isExpanded;

	const collapse = useCallback(() => setIsExpanded(false), []);

	useDismissOnOutsideInteraction(rootRef, isExpanded && !isDocked && !isSectionsMenuOpen, collapse);

	if (!hasContent && !isSectionsMenuOpen) {
		if (isExpanded) {
			setIsExpanded(false);
		}
		return null;
	}

	const toggle = () => {
		setIsExpanded((value) => !value);
	};
	const openStory = (story: StorySummary) => {
		openSidePanel(<LazyStoryViewer chatId={chatId} storySlug={story.id} />, story.id);
		setIsExpanded(false);
	};
	const openMentioned = (story: ResolvedStory) => {
		openMentionedStory(story);
		setIsExpanded(false);
	};
	const openFile = (file: FileArtifact) => {
		openSidePanel(<LazyAttachmentViewer path={file.path} fileName={file.filename} />);
		setIsExpanded(false);
	};
	const revealQuery = (query: QueryArtifact) => {
		revealToolCall(query.toolCallId);
		setIsExpanded(false);
	};

	return (
		<ChatPanelSectionsMenu onOpenChange={setIsSectionsMenuOpen}>
			<div ref={rootRef} className='contents'>
				{hasContent && !isDocked && (
					<Button
						variant='outline'
						size='icon-sm'
						className='w-auto gap-1.5 rounded-full border px-2 hover:rounded-full'
						onClick={toggle}
						aria-expanded={isOpen}
						aria-label={`Overview (${count})`}
					>
						<Layers className='size-3' strokeWidth={2.25} />
						<span className={cn('text-xs', labelClassName)}>Overview</span>
						{count > 0 && <ItemCount count={count} />}
						<ChevronDown className={cn('size-3 transition-transform', isOpen && 'rotate-180')} />
					</Button>
				)}
				{hasContent && isOpen && (
					<div
						className={cn(
							'absolute top-full z-20 flex w-72 flex-col gap-2 rounded-lg border bg-popover p-2 text-popover-foreground animate-fade-in',
							panelClassName,
						)}
					>
						{isDocked && <PanelHeading count={count} />}
						<OverviewSections
							sections={sections}
							artifacts={artifacts}
							mentionedStories={mentionedStories}
							contextUsage={shownContextUsage}
							budget={shownBudget}
							onOpenStory={openStory}
							onOpenMentionedStory={openMentioned}
							onOpenFile={openFile}
							onRevealQuery={revealQuery}
						/>
						{showsCostWarning && <ConversationCostPanelWarning />}
					</div>
				)}
			</div>
		</ChatPanelSectionsMenu>
	);
}

/** Whether the overview panel is docked beside the chat and taking over conversation warnings from the input. */
export function useIsChatOverviewDocked(chatColumn: HTMLElement | null | undefined): boolean {
	const sections = useVisibleSections();
	return useHasRoomBesideChat(chatColumn) && sections.length > 0;
}

/** The sections the user picked, without queries when tool calls are hidden since they cannot be revealed then. */
function useVisibleSections(): ChatPanelSection[] {
	const [sections] = useChatPanelSections();
	const [density] = useToolCallDensity();
	return density === 'hidden' ? sections.filter((section) => section !== 'queries') : sections;
}

function BudgetBar({ budget }: { budget: TightestBudget }) {
	return (
		<UsageBar
			label='Budget'
			detail={`${formatUsd(budget.spendUsd, 2)}/${formatUsd(budget.limitUsd)}`}
			percent={(budget.spendUsd / budget.limitUsd) * 100}
			hint={`${budget.label} · resets ${budget.resetLabel}`}
		/>
	);
}

function PanelHeading({ count }: { count: number }) {
	return (
		<div className='flex items-center gap-1.5 px-2 pt-1 text-xs font-medium'>
			<Layers className='size-3.5' strokeWidth={2.25} />
			<span>Overview</span>
			{count > 0 && <ItemCount count={count} />}
		</div>
	);
}

function ItemCount({ count }: { count: number }) {
	return <span className='rounded-full bg-muted px-1.5 text-[10px] font-medium tabular-nums'>{count}</span>;
}

interface OverviewSectionsProps {
	sections: readonly ChatPanelSection[];
	artifacts: ChatArtifacts;
	mentionedStories: ResolvedStory[];
	contextUsage: ContextUsage | null;
	budget: TightestBudget | null;
	onOpenStory: (story: StorySummary) => void;
	onOpenMentionedStory: (story: ResolvedStory) => void;
	onOpenFile: (file: FileArtifact) => void;
	onRevealQuery: (query: QueryArtifact) => void;
}

/** Renders the sections in the order the user picked. */
function OverviewSections({ sections, ...sectionProps }: OverviewSectionsProps) {
	return (
		<div className='flex max-h-96 flex-col gap-3 overflow-y-auto empty:hidden'>
			{sections.map((section) => (
				<OverviewSection key={section} section={section} {...sectionProps} />
			))}
		</div>
	);
}

type OverviewSectionProps = Omit<OverviewSectionsProps, 'sections'> & { section: ChatPanelSection };

function OverviewSection({
	section,
	artifacts,
	mentionedStories,
	contextUsage,
	budget,
	onOpenStory,
	onOpenMentionedStory,
	onOpenFile,
	onRevealQuery,
}: OverviewSectionProps) {
	switch (section) {
		case 'stories':
			return (
				<StoriesSection
					stories={artifacts.stories}
					mentionedStories={mentionedStories}
					onOpenStory={onOpenStory}
					onOpenMentionedStory={onOpenMentionedStory}
				/>
			);
		case 'queries':
			return (
				artifacts.queries.length > 0 && (
					<QueriesSection queries={artifacts.queries} onRevealQuery={onRevealQuery} />
				)
			);
		case 'files':
			return <FilesSection files={artifacts.files} onOpenFile={onOpenFile} />;
		case 'contextWindow':
			return (
				contextUsage && (
					<ContextWindowBar tokensUsed={contextUsage.tokensUsed} contextWindow={contextUsage.contextWindow} />
				)
			);
		case 'budget':
			return budget && <BudgetBar budget={budget} />;
	}
}

function StoriesSection({
	stories,
	mentionedStories,
	onOpenStory,
	onOpenMentionedStory,
}: {
	stories: StorySummary[];
	mentionedStories: ResolvedStory[];
	onOpenStory: (story: StorySummary) => void;
	onOpenMentionedStory: (story: ResolvedStory) => void;
}) {
	const storyCount = stories.length + mentionedStories.length;
	if (storyCount === 0) {
		return null;
	}

	return (
		<ArtifactSection title='Stories' count={storyCount}>
			{stories.map((story) => (
				<ArtifactItem
					key={story.id}
					icon={<StoryIcon className='size-3.5 text-foreground' strokeWidth={2.25} />}
					label={story.title || story.id}
					onClick={() => onOpenStory(story)}
				/>
			))}
			{mentionedStories.map((story) => (
				<ArtifactItem
					key={story.storyId}
					icon={<MentionedStoryIcon />}
					label={story.title}
					title='Mentioned in this chat'
					onClick={() => onOpenMentionedStory(story)}
				/>
			))}
		</ArtifactSection>
	);
}

function FilesSection({ files, onOpenFile }: { files: FileArtifact[]; onOpenFile: (file: FileArtifact) => void }) {
	if (files.length === 0) {
		return null;
	}

	return (
		<ArtifactSection title='Files' count={files.length}>
			{files.map((file) => (
				<ArtifactItem
					key={file.path}
					icon={<AttachmentFileIcon fileName={file.path} className='size-3.5' />}
					label={file.filename}
					title={file.path}
					onClick={() => onOpenFile(file)}
				/>
			))}
		</ArtifactSection>
	);
}

function QueriesSection({
	queries,
	onRevealQuery,
}: {
	queries: QueryArtifact[];
	onRevealQuery: (query: QueryArtifact) => void;
}) {
	const [search, setSearch] = useState('');
	const isLong = queries.length > QUERY_SEARCH_THRESHOLD;
	const matchingQueries = queries.filter((query) => matchesQuerySearch(query, search));

	return (
		<ArtifactSection title='Queries' count={queries.length} defaultCollapsed={isLong}>
			{isLong && (
				<SearchField value={search} onChange={setSearch} placeholder='Search queries' className='mx-1 mb-1' />
			)}
			{matchingQueries.map((query) => (
				<ArtifactItem
					key={query.id}
					icon={<Table2 className='size-3.5 text-muted-foreground' strokeWidth={2.25} />}
					label={query.title || query.id}
					detail={describeQuery(query)}
					title={query.id}
					onClick={() => onRevealQuery(query)}
				/>
			))}
			{matchingQueries.length === 0 && <p className='px-2 py-1.5 text-xs text-muted-foreground'>No match</p>}
		</ArtifactSection>
	);
}

interface ArtifactSectionProps {
	title: string;
	count: number;
	defaultCollapsed?: boolean;
	children: ReactNode;
}

/** Follows `defaultCollapsed` until the user toggles the section, so a list that grows long while open still folds. */
function ArtifactSection({ title, count, defaultCollapsed = false, children }: ArtifactSectionProps) {
	const [collapsedByUser, setCollapsedByUser] = useState<boolean | null>(null);
	const isCollapsed = collapsedByUser ?? defaultCollapsed;

	return (
		<section className='flex flex-col gap-0.5'>
			<button
				type='button'
				onClick={() => setCollapsedByUser(!isCollapsed)}
				aria-expanded={!isCollapsed}
				className='flex w-full cursor-pointer items-center gap-1 rounded-md px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground'
			>
				<span className='flex-1 text-left'>{title}</span>
				<span className='tabular-nums'>{count}</span>
				<ChevronDown className={cn('size-3 transition-transform', isCollapsed && '-rotate-90')} />
			</button>
			{!isCollapsed && children}
		</section>
	);
}

interface ArtifactItemProps {
	icon: ReactNode;
	label: string;
	detail?: string;
	title?: string;
	onClick: () => void;
}

function ArtifactItem({ icon, label, detail, title, onClick }: ArtifactItemProps) {
	return (
		<button
			type='button'
			onClick={onClick}
			title={title}
			className='group flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent'
		>
			<span className='shrink-0'>{icon}</span>
			<span className='min-w-0 flex-1 truncate'>{label}</span>
			{detail && <span className='shrink-0 text-xs text-muted-foreground'>{detail}</span>}
		</button>
	);
}

function MentionedStoryIcon() {
	return (
		<span className='relative flex'>
			<StoryIcon className='size-3.5 text-foreground' strokeWidth={2.25} />
			<span className='absolute -top-1 -right-1 flex size-2.5 items-center justify-center rounded-full text-foreground bg-background group-hover:bg-accent'>
				<AtSign className='size-2' strokeWidth={3} />
			</span>
		</span>
	);
}

/** Whether the chat column is wide enough for the panel to sit beside the messages without covering them. */
function useHasRoomBesideChat(chatColumn: HTMLElement | null | undefined) {
	const [hasRoom, setHasRoom] = useState(false);

	useEffect(() => {
		if (!chatColumn) {
			setHasRoom(false);
			return;
		}

		const observer = new ResizeObserver(() => {
			setHasRoom(hasRoomBesideChat(chatColumn.clientWidth));
		});
		observer.observe(chatColumn);
		return () => observer.disconnect();
	}, [chatColumn]);

	return hasRoom;
}

function useDismissOnOutsideInteraction(
	rootRef: RefObject<HTMLElement | null>,
	isActive: boolean,
	onDismiss: () => void,
) {
	useEffect(() => {
		if (!isActive) {
			return;
		}

		const handlePointerDown = (event: PointerEvent) => {
			if (!rootRef.current?.contains(event.target as Node)) {
				onDismiss();
			}
		};
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				onDismiss();
			}
		};
		document.addEventListener('pointerdown', handlePointerDown);
		document.addEventListener('keydown', handleKeyDown);
		return () => {
			document.removeEventListener('pointerdown', handlePointerDown);
			document.removeEventListener('keydown', handleKeyDown);
		};
	}, [rootRef, isActive, onDismiss]);
}

function hasRoomBesideChat(columnWidth: number): boolean {
	const gutter = (columnWidth - CHAT_COLUMN_MAX_WIDTH) / 2;
	return gutter >= PANEL_WIDTH + PANEL_HORIZONTAL_MARGIN;
}

function matchesQuerySearch(query: QueryArtifact, search: string): boolean {
	const needle = search.trim().toLowerCase();
	if (!needle) {
		return true;
	}
	return [query.title ?? '', query.id, ...query.columns].some((text) => text.toLowerCase().includes(needle));
}

function describeQuery(query: QueryArtifact): string {
	const rows = `${query.rowCount} ${query.rowCount === 1 ? 'row' : 'rows'}`;
	const columns = `${query.columns.length} ${query.columns.length === 1 ? 'col' : 'cols'}`;
	return `${rows} · ${columns}`;
}
