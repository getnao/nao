import {
	AtSign,
	ChevronDown,
	Folder,
	ImageIcon,
	Layers,
	MapIcon,
	Plus,
	Presentation,
	Slash,
	Table2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPeriodElapsedRatio } from '@nao/shared/date';
import type { ReactNode, RefObject } from 'react';
import type { ChatPanelSection } from '@nao/shared/types';
import type { UsageLevel } from '@/components/ui/usage-bar';
import type { TightestBudget } from '@/hooks/use-tightest-budget';
import type { ChartArtifact, ChatArtifacts, FileArtifact, MentionArtifact, QueryArtifact } from '@/lib/chat-artifacts';
import type { LocalStorage } from '@/lib/local-storage';
import type { StorySummary } from '@/lib/story.utils';
import type { ResolvedStory } from '@/hooks/use-mentioned-stories';

import { AttachmentFileIcon } from '@/components/attachment-file-icon';
import { ConversationCostPanelWarning } from '@/components/chat-input-conversation-cost-warning';
import { ChatPanelSectionsMenu } from '@/components/chat-panel-sections-menu';
import { LazyAttachmentViewer } from '@/components/side-panel/lazy-attachment-viewer';
import { useOpenStoryInSidePanel } from '@/components/side-panel/open-story-in-side-panel';
import { LazyStoryViewer } from '@/components/side-panel/lazy-story-viewer';
import { chartTypeIcon } from '@/components/tool-calls/chart-type-picker';
import { Button } from '@/components/ui/button';
import { ContextWindowBar } from '@/components/ui/chat-input-context-window-ring';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SearchField } from '@/components/ui/search-field';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { UsageBar } from '@/components/ui/usage-bar';
import StoryIcon from '@/components/ui/story-icon';
import { useAgentActions, useAgentMessagesSelector } from '@/contexts/agent.provider';
import { useSetChatInputCallback } from '@/contexts/set-chat-input-callback';
import { useSidePanelActions } from '@/contexts/side-panel';
import { useChatContextUsage } from '@/hooks/use-chat-context-usage';
import { useChatStories } from '@/hooks/use-chat-stories';
import { useEffectiveUserGroupFeatures } from '@/hooks/use-effective-user-group-features';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { useOpenMentionedStory, useMentionedStories } from '@/hooks/use-mentioned-stories';
import { useTightestBudget } from '@/hooks/use-tightest-budget';
import { useToolCallDensity } from '@/hooks/use-tool-call-density';
import { useChatPanelSections } from '@/hooks/use-user-preferences';
import { areChatArtifactsEqual, collectChatArtifacts, countChatArtifacts, labelChart } from '@/lib/chat-artifacts';
import { createLocalStorage } from '@/lib/local-storage';
import { formatUsd } from '@/lib/member-budget';
import { revealToolCall } from '@/lib/tool-call-reveal';
import { cn } from '@/lib/utils';

/** Mirrors `max-w-3xl` on the conversation column. */
const CHAT_COLUMN_MAX_WIDTH = 768;
/** Mirrors `w-72` on the panel. */
const PANEL_WIDTH = 288;
/** Right offset of the panel plus the breathing room kept from the chat column. */
const PANEL_HORIZONTAL_MARGIN = 32;
/** Past this many queries, the section starts collapsed. */
const QUERY_COLLAPSE_THRESHOLD = 2;
/** Past this many queries, the section offers a search. */
const QUERY_SEARCH_THRESHOLD = 4;
/** How far, in points of the budget, spend may run ahead of the period before the bar turns amber. */
const BUDGET_PACE_TOLERANCE_PERCENT = 10;
const BUDGET_CRITICAL_PERCENT = 90;

type CollapsibleSection = Extract<ChatPanelSection, 'stories' | 'charts' | 'queries' | 'files' | 'mentions'>;
type StoryFormat = 'story' | 'slides';

const COLLAPSED_SECTION_STORAGES: Record<CollapsibleSection, LocalStorage<boolean | null>> = {
	stories: createLocalStorage<boolean>('nao-chat-details-collapsed-stories'),
	charts: createLocalStorage<boolean>('nao-chat-details-collapsed-charts'),
	queries: createLocalStorage<boolean>('nao-chat-details-collapsed-queries'),
	files: createLocalStorage<boolean>('nao-chat-details-collapsed-files'),
	mentions: createLocalStorage<boolean>('nao-chat-details-collapsed-mentions'),
};

const CREATE_STORY_PROMPTS: Record<StoryFormat, string> = {
	story: 'Create a story from this analysis',
	slides: 'Create a slide deck from this analysis',
};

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
 * Details of the conversation: its queries, charts, files, stories and what the user mentioned, and how full its
 * context window is.
 * The user picks and orders the sections in their settings or by right-clicking the panel. The panel
 * stays docked beside the chat whenever the column leaves room for it; otherwise it collapses to a header
 * pill the user can expand on demand.
 * The panel is absolutely positioned, so the header rendering the menu must be positioned.
 */
export function ChatArtifactsMenu({ chatId, chatColumn, panelClassName, labelClassName }: ChatArtifactsMenuProps) {
	const sections = useVisibleSections();
	const [toolCallDensity] = useToolCallDensity();
	const { open: openSidePanel } = useSidePanelActions();
	const messageArtifacts = useAgentMessagesSelector(collectChatArtifacts, areChatArtifactsEqual);
	const { isReadonly } = useAgentActions();
	const stories = useChatStories(chatId, messageArtifacts.stories, !isReadonly);
	const artifacts = useMemo(() => ({ ...messageArtifacts, stories }), [messageArtifacts, stories]);
	const { contextUsage } = useChatContextUsage();
	const mentionedStories = useMentionedStories(chatId, artifacts.mentionedStories);
	const openMentionedStory = useOpenMentionedStory(useOpenStoryInSidePanel());
	const showsStories = sections.includes('stories');
	const storyCreation = useStoryCreation(artifacts);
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
	const showsStoryNudge = showsStories && storyCreation.formats.length > 0;
	const hasContent = count > 0 || showsStoryNudge || !!shownContextUsage || !!shownBudget || showsCostWarning;
	const [isExpanded, setIsExpanded] = useState(false);
	const [isSectionsMenuOpen, setIsSectionsMenuOpen] = useState(false);
	const [isCreateStoryMenuOpen, setIsCreateStoryMenuOpen] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const isOpen = isDocked || isExpanded;

	const collapse = useCallback(() => setIsExpanded(false), []);

	useDismissOnOutsideInteraction(
		rootRef,
		isExpanded && !isDocked && !isSectionsMenuOpen && !isCreateStoryMenuOpen,
		collapse,
	);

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
	const revealFile = (file: FileArtifact) => {
		if (file.origin === 'created' && toolCallDensity === 'hidden') {
			openSidePanel(<LazyAttachmentViewer path={file.path} fileName={file.filename} />);
		} else {
			revealToolCall(file.revealTargetId);
		}
		setIsExpanded(false);
	};
	const revealArtifact = ({ toolCallId }: { toolCallId: string }) => {
		revealToolCall(toolCallId);
		setIsExpanded(false);
	};
	const createStory = (format: StoryFormat) => {
		storyCreation.create(format);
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
						aria-label={`Chat details (${count})`}
					>
						<Layers className='size-3' strokeWidth={2.25} />
						<span className={cn('text-xs', labelClassName)}>Chat details</span>
						{count > 0 && <ItemCount count={count} />}
						<ChevronDown className={cn('size-3 transition-transform', isOpen && 'rotate-180')} />
					</Button>
				)}
				{hasContent && isOpen && (
					<div
						className={cn(
							'absolute top-full z-20 flex max-h-[calc(100dvh-7rem)] w-72 flex-col gap-2 overflow-y-auto rounded-lg border bg-popover p-2 text-popover-foreground animate-fade-in',
							panelClassName,
						)}
					>
						<OverviewSections
							sections={sections}
							artifacts={artifacts}
							mentionedStories={mentionedStories}
							contextUsage={shownContextUsage}
							budget={shownBudget}
							storyFormats={storyCreation.formats}
							onOpenStory={openStory}
							onOpenMentionedStory={openMentioned}
							onRevealFile={revealFile}
							onRevealArtifact={revealArtifact}
							onCreateStory={createStory}
							onCreateStoryMenuOpenChange={setIsCreateStoryMenuOpen}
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

/** The story formats the user may create once the conversation has queried data to build them from. */
function useStoryCreation(artifacts: ChatArtifacts) {
	const setChatInput = useSetChatInputCallback();
	const { storyCreationEnabled, customStoryCreationEnabled } = useEffectiveUserGroupFeatures();
	const canCreate = storyCreationEnabled && artifacts.queries.length > 0;
	const formats: StoryFormat[] = !canCreate ? [] : customStoryCreationEnabled ? ['story', 'slides'] : ['story'];
	const create = (format: StoryFormat) => setChatInput.fire(CREATE_STORY_PROMPTS[format]);
	return { formats, create };
}

/** The tick marks where spend would be if it went evenly over the period, so the bar only warns when spend runs ahead of it. */
function BudgetBar({ budget }: { budget: TightestBudget }) {
	const usedPercent = (budget.spendUsd / budget.limitUsd) * 100;
	const pacePercent = getPeriodElapsedRatio(budget.period) * 100;
	return (
		<UsageBar
			label='Budget'
			detail={`${formatUsd(budget.spendUsd, 2)}/${formatUsd(budget.limitUsd)}`}
			percent={usedPercent}
			level={budgetUsageLevel(usedPercent, pacePercent)}
			hint={`${budget.label} · resets ${budget.resetLabel}`}
			marker={{
				percent: pacePercent,
				label: 'Budget pace',
				tooltip: describeBudgetPace(budget, usedPercent, pacePercent),
			}}
		/>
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
	storyFormats: StoryFormat[];
	onOpenStory: (story: StorySummary) => void;
	onOpenMentionedStory: (story: ResolvedStory) => void;
	onRevealFile: (file: FileArtifact) => void;
	onRevealArtifact: (artifact: ChartArtifact | QueryArtifact) => void;
	onCreateStory: (format: StoryFormat) => void;
	onCreateStoryMenuOpenChange: (isOpen: boolean) => void;
}

/** Renders the sections in the order the user picked. */
function OverviewSections({ sections, ...sectionProps }: OverviewSectionsProps) {
	return (
		<div className='flex flex-col gap-3 empty:hidden'>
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
	storyFormats,
	onOpenStory,
	onOpenMentionedStory,
	onRevealFile,
	onRevealArtifact,
	onCreateStory,
	onCreateStoryMenuOpenChange,
}: OverviewSectionProps) {
	switch (section) {
		case 'stories':
			return (
				<StoriesSection
					stories={artifacts.stories}
					slideStoryIds={artifacts.slideStoryIds}
					mentionedStories={mentionedStories}
					storyFormats={storyFormats}
					onOpenStory={onOpenStory}
					onOpenMentionedStory={onOpenMentionedStory}
					onCreateStory={onCreateStory}
					onCreateStoryMenuOpenChange={onCreateStoryMenuOpenChange}
				/>
			);
		case 'charts':
			return <ChartsSection charts={artifacts.charts} onRevealChart={onRevealArtifact} />;
		case 'queries':
			return (
				artifacts.queries.length > 0 && (
					<QueriesSection queries={artifacts.queries} onRevealQuery={onRevealArtifact} />
				)
			);
		case 'files':
			return <FilesSection files={artifacts.files} onRevealFile={onRevealFile} />;
		case 'mentions':
			return <MentionsSection mentions={artifacts.mentions} />;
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
	slideStoryIds,
	mentionedStories,
	storyFormats,
	onOpenStory,
	onOpenMentionedStory,
	onCreateStory,
	onCreateStoryMenuOpenChange,
}: {
	stories: StorySummary[];
	slideStoryIds: string[];
	mentionedStories: ResolvedStory[];
	storyFormats: StoryFormat[];
	onOpenStory: (story: StorySummary) => void;
	onOpenMentionedStory: (story: ResolvedStory) => void;
	onCreateStory: (format: StoryFormat) => void;
	onCreateStoryMenuOpenChange: (isOpen: boolean) => void;
}) {
	const storyCount = stories.length + mentionedStories.length;
	if (storyCount === 0 && storyFormats.length === 0) {
		return null;
	}

	return (
		<ArtifactSection
			section='stories'
			title='Stories'
			count={storyCount}
			action={
				storyFormats.length > 0 && (
					<CreateStoryMenu
						formats={storyFormats}
						onCreate={onCreateStory}
						onOpenChange={onCreateStoryMenuOpenChange}
					/>
				)
			}
		>
			{stories.map((story) => {
				const isSlides = slideStoryIds.includes(story.id);
				const Icon = isSlides ? Presentation : StoryIcon;
				return (
					<ArtifactItem
						key={story.id}
						icon={<Icon className='size-3.5 text-foreground' strokeWidth={2.25} />}
						label={story.title || story.id}
						tooltip={isSlides ? 'Slides' : undefined}
						onClick={() => onOpenStory(story)}
					/>
				);
			})}
			{mentionedStories.map((story) => (
				<ArtifactItem
					key={story.storyId}
					icon={<MentionedStoryIcon />}
					label={story.title}
					tooltip='Mentioned in this chat'
					onClick={() => onOpenMentionedStory(story)}
				/>
			))}
			{storyCount === 0 && (
				<p className='px-2 py-1 text-xs text-muted-foreground'>Turn this analysis into a story to share it.</p>
			)}
		</ArtifactSection>
	);
}

function CreateStoryMenu({
	formats,
	onCreate,
	onOpenChange,
}: {
	formats: StoryFormat[];
	onCreate: (format: StoryFormat) => void;
	onOpenChange: (isOpen: boolean) => void;
}) {
	return (
		<DropdownMenu onOpenChange={onOpenChange}>
			<DropdownMenuTrigger asChild>
				<button
					type='button'
					aria-label='Create a story'
					className='flex size-4 cursor-pointer items-center justify-center rounded-sm hover:bg-accent hover:text-foreground'
				>
					<Plus className='size-3' strokeWidth={2.5} />
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='start'>
				{formats.includes('story') && (
					<DropdownMenuItem onSelect={() => onCreate('story')}>
						<StoryIcon className='size-3.5' strokeWidth={2.25} />
						Story
					</DropdownMenuItem>
				)}
				{formats.includes('slides') && (
					<DropdownMenuItem onSelect={() => onCreate('slides')}>
						<Presentation className='size-3.5' strokeWidth={2.25} />
						Slides
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function ChartsSection({
	charts,
	onRevealChart,
}: {
	charts: ChartArtifact[];
	onRevealChart: (chart: ChartArtifact) => void;
}) {
	if (charts.length === 0) {
		return null;
	}

	return (
		<ArtifactSection section='charts' title='Charts' count={charts.length}>
			{charts.map((chart) => (
				<ArtifactItem
					key={chart.toolCallId}
					icon={<ChartKindIcon kind={chart.kind} />}
					label={labelChart(chart)}
					onClick={() => onRevealChart(chart)}
				/>
			))}
		</ArtifactSection>
	);
}

function FilesSection({ files, onRevealFile }: { files: FileArtifact[]; onRevealFile: (file: FileArtifact) => void }) {
	if (files.length === 0) {
		return null;
	}

	return (
		<ArtifactSection section='files' title='Files' count={files.length}>
			{files.map((file) => (
				<ArtifactItem
					key={file.path}
					icon={
						file.kind === 'image' ? (
							<ImageIcon className='size-3.5 text-muted-foreground' />
						) : (
							<AttachmentFileIcon fileName={file.path} className='size-3.5' />
						)
					}
					label={file.filename}
					tooltip={file.kind === 'image' ? undefined : <span className='break-all'>{file.path}</span>}
					onClick={() => onRevealFile(file)}
				/>
			))}
		</ArtifactSection>
	);
}

function MentionsSection({ mentions }: { mentions: MentionArtifact[] }) {
	if (mentions.length === 0) {
		return null;
	}

	return (
		<ArtifactSection section='mentions' title='Used in this chat' count={mentions.length}>
			<div className='flex flex-wrap gap-1 px-2 py-1'>
				{mentions.map((mention) => (
					<SimpleTooltip key={`${mention.kind}:${mention.id}`} content={mention.id}>
						<span className='flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs'>
							<MentionKindIcon kind={mention.kind} />
							<span className='truncate'>{mention.label}</span>
						</span>
					</SimpleTooltip>
				))}
			</div>
		</ArtifactSection>
	);
}

function MentionKindIcon({ kind }: { kind: MentionArtifact['kind'] }) {
	const Icon = kind === 'table' ? Table2 : kind === 'schema' ? Folder : Slash;
	return <Icon className='size-3 shrink-0 text-muted-foreground' strokeWidth={2.25} />;
}

function QueriesSection({
	queries,
	onRevealQuery,
}: {
	queries: QueryArtifact[];
	onRevealQuery: (query: QueryArtifact) => void;
}) {
	const [search, setSearch] = useState('');
	const isSearchable = queries.length > QUERY_SEARCH_THRESHOLD;
	const matchingQueries = queries.filter((query) => matchesQuerySearch(query, search));

	return (
		<ArtifactSection
			section='queries'
			title='Queries'
			count={queries.length}
			defaultCollapsed={queries.length > QUERY_COLLAPSE_THRESHOLD}
		>
			{isSearchable && (
				<SearchField value={search} onChange={setSearch} placeholder='Search queries' className='mx-1 mb-1' />
			)}
			{matchingQueries.map((query) => (
				<ArtifactItem
					key={query.id}
					icon={<Table2 className='size-3.5 text-muted-foreground' strokeWidth={2.25} />}
					label={query.title || query.id}
					detail={describeQueryShape(query)}
					tooltip={<QueryTooltip query={query} />}
					onClick={() => onRevealQuery(query)}
				/>
			))}
			{matchingQueries.length === 0 && <p className='px-2 py-1.5 text-xs text-muted-foreground'>No match</p>}
		</ArtifactSection>
	);
}

function QueryTooltip({ query }: { query: QueryArtifact }) {
	return (
		<span className='flex flex-col'>
			<span className='break-all'>{query.id}</span>
			<span className='text-muted-foreground'>{describeQueryShapeInWords(query)}</span>
		</span>
	);
}

interface ArtifactSectionProps {
	section: CollapsibleSection;
	title: string;
	count: number;
	defaultCollapsed?: boolean;
	action?: ReactNode;
	children: ReactNode;
}

/**
 * Follows `defaultCollapsed` until the user toggles the section, so a list that grows long while open still folds.
 * The user's choice is remembered across chats.
 */
function ArtifactSection({ section, title, count, defaultCollapsed = false, action, children }: ArtifactSectionProps) {
	const [collapsedByUser, setCollapsedByUser] = useLocalStorage(COLLAPSED_SECTION_STORAGES[section]);
	const isCollapsed = collapsedByUser ?? defaultCollapsed;
	const toggle = () => setCollapsedByUser(!isCollapsed);

	return (
		<section className='flex flex-col gap-0.5'>
			<div className='group/section-header flex items-center gap-1 px-2 pb-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground'>
				<button
					type='button'
					onClick={toggle}
					aria-expanded={!isCollapsed}
					className='cursor-pointer uppercase group-hover/section-header:text-foreground'
				>
					{title}
				</button>
				{action}
				<button
					type='button'
					onClick={toggle}
					tabIndex={-1}
					aria-hidden
					className='flex flex-1 cursor-pointer items-center justify-end gap-1 self-stretch group-hover/section-header:text-foreground'
				>
					{count > 0 && <span className='tabular-nums'>{count}</span>}
					<ChevronDown className={cn('size-3 transition-transform', isCollapsed && '-rotate-90')} />
				</button>
			</div>
			{!isCollapsed && children}
		</section>
	);
}

interface ArtifactItemProps {
	icon: ReactNode;
	label: ReactNode;
	detail?: string;
	tooltip?: ReactNode;
	onClick: () => void;
}

function ArtifactItem({ icon, label, detail, tooltip, onClick }: ArtifactItemProps) {
	const button = (
		<button
			type='button'
			onClick={onClick}
			className='group flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent'
		>
			<span className='shrink-0'>{icon}</span>
			<span className='min-w-0 flex-1 truncate'>{label}</span>
			{detail && <span className='shrink-0 text-xs text-muted-foreground tabular-nums'>{detail}</span>}
		</button>
	);

	return tooltip ? <SimpleTooltip content={tooltip}>{button}</SimpleTooltip> : button;
}

function ChartKindIcon({ kind }: { kind: string }) {
	const Icon = kind === 'map' ? MapIcon : kind === 'table' ? Table2 : chartTypeIcon(kind);
	return <Icon className='size-3.5 text-muted-foreground' strokeWidth={2.25} />;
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

function describeQueryShape(query: QueryArtifact): string {
	return `${query.rowCount} × ${query.columns.length}`;
}

function describeQueryShapeInWords(query: QueryArtifact): string {
	const rows = `${query.rowCount} ${query.rowCount === 1 ? 'row' : 'rows'}`;
	const columns = `${query.columns.length} ${query.columns.length === 1 ? 'column' : 'columns'}`;
	return `${rows}, ${columns}`;
}

function budgetUsageLevel(usedPercent: number, pacePercent: number): UsageLevel {
	if (usedPercent >= BUDGET_CRITICAL_PERCENT) {
		return 'critical';
	}
	return usedPercent > pacePercent + BUDGET_PACE_TOLERANCE_PERCENT ? 'high' : 'low';
}

function describeBudgetPace(budget: TightestBudget, usedPercent: number, pacePercent: number): string {
	const pace = usedPercent > pacePercent ? 'over' : 'under';
	return `You've used ${Math.round(usedPercent)}% of this budget and ${Math.round(pacePercent)}% of the ${budget.period} has passed, so you're ${pace} pace. It resets ${budget.resetLabel}.`;
}
