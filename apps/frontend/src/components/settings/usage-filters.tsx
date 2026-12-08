import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useState } from 'react';
import { KeyRound, Radio, Split, ThumbsUp, Users, Wrench } from 'lucide-react';
import { CHAT_REPLAY_FEEDBACK_STATES, CHAT_REPLAY_TOOL_STATES, providerLabel } from '@nao/shared/types';
import { USAGE_SOURCES } from '@nao/backend/usage';
import type { SavedUsagePeriod, SavedUsagePeriodInput, UsagePeriodSelection, UsageSource } from '@nao/backend/usage';
import type {
	ChatReplayFeedbackState,
	ChatReplayToolState,
	LlmProvider,
	ProjectChatReplayFacets,
} from '@nao/shared/types';
import type { LucideIcon } from 'lucide-react';
import { UsagePeriodFilter } from '@/components/settings/usage-period-filter';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandInput, CommandList } from '@/components/ui/command';
import { MultiSelectActions, MultiSelectOption } from '@/components/ui/multi-select-option';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

interface UsageFiltersProps {
	showUsageControls?: boolean;
	showUserControls?: boolean;
	provider: LlmProvider | 'all';
	onProviderChange: (value: LlmProvider | 'all') => void;
	periodSelection: UsagePeriodSelection;
	onPeriodSelectionChange: (value: UsagePeriodSelection) => void | Promise<void>;
	savedPeriods: SavedUsagePeriod[];
	isPeriodLoading?: boolean;
	periodError?: string;
	onRetryPeriod?: () => void;
	onCreateSavedPeriod: (value: SavedUsagePeriodInput) => void | Promise<void>;
	onUpdateSavedPeriod: (value: SavedUsagePeriod) => void | Promise<void>;
	onDeleteSavedPeriod: (id: string) => void | Promise<void>;
	availableProviders: LlmProvider[] | undefined;
	availableCredentials?: Array<{ id: string; name: string }>;
	selectedCredentialIds?: string[];
	onSelectedCredentialIdsChange?: (value: string[] | undefined) => void;
	chatFacets: ProjectChatReplayFacets | undefined;
	selectedUserNames: string[] | undefined;
	onSelectedUserNamesChange: (value: string[] | undefined) => void;
	selectedSources: UsageSource[] | undefined;
	onSelectedSourcesChange: (value: UsageSource[] | undefined) => void;
	splitByUser?: boolean;
	onSplitByUserChange?: (value: boolean) => void;
}

export function UsageFilters({
	showUsageControls = true,
	showUserControls = true,
	provider,
	onProviderChange,
	periodSelection,
	onPeriodSelectionChange,
	savedPeriods,
	isPeriodLoading,
	periodError,
	onRetryPeriod,
	onCreateSavedPeriod,
	onUpdateSavedPeriod,
	onDeleteSavedPeriod,
	availableProviders,
	availableCredentials,
	selectedCredentialIds,
	onSelectedCredentialIdsChange,
	chatFacets,
	selectedUserNames,
	onSelectedUserNamesChange,
	selectedSources,
	onSelectedSourcesChange,
	splitByUser = false,
	onSplitByUserChange,
}: UsageFiltersProps) {
	const { t } = useLocale();
	return (
		<div className='flex flex-wrap items-center gap-2'>
			{showUsageControls && (
				<>
					<Select value={provider} onValueChange={(v) => onProviderChange(v as LlmProvider | 'all')}>
						<SelectTrigger className='w-36 text-xs'>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value='all'><LocalizedText text={"All providers"} /></SelectItem>
							{availableProviders?.map((p) => (
								<SelectItem key={p} value={p}>
									{providerLabel(p)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<UsagePeriodFilter
						value={periodSelection}
						savedPeriods={savedPeriods}
						isLoading={isPeriodLoading}
						error={periodError}
						onRetry={onRetryPeriod}
						onChange={onPeriodSelectionChange}
						onCreateSavedPeriod={onCreateSavedPeriod}
						onUpdateSavedPeriod={onUpdateSavedPeriod}
						onDeleteSavedPeriod={onDeleteSavedPeriod}
					/>
					{onSelectedCredentialIdsChange && (
						<MultiSelectFilter
							label={t("Credentials")}
							icon={KeyRound}
							options={(availableCredentials ?? []).map((credential) => ({
								value: credential.id,
								label: credential.name,
							}))}
							selectedValues={selectedCredentialIds}
							onChange={onSelectedCredentialIdsChange}
						/>
					)}
				</>
			)}

			<SourceAndUserFilters
				chatFacets={chatFacets}
				selectedUserNames={selectedUserNames}
				onSelectedUserNamesChange={onSelectedUserNamesChange}
				selectedSources={selectedSources}
				onSelectedSourcesChange={onSelectedSourcesChange}
				showUserControls={showUserControls}
			/>
			{showUsageControls && showUserControls && onSplitByUserChange && (
				<ToggleFilter
					label={t("Split per user")}
					icon={Split}
					pressed={splitByUser}
					onPressedChange={onSplitByUserChange}
				/>
			)}
		</div>
	);
}

type SourceAndUserFiltersProps = Pick<
	UsageFiltersProps,
	'chatFacets' | 'selectedUserNames' | 'onSelectedUserNamesChange' | 'selectedSources' | 'onSelectedSourcesChange'
> & {
	showUserControls?: boolean;
};

export function SourceAndUserFilters({
	chatFacets,
	selectedUserNames,
	onSelectedUserNamesChange,
	selectedSources,
	onSelectedSourcesChange,
	showUserControls = true,
}: SourceAndUserFiltersProps) {
	const { t } = useLocale();
	const userOptions = (chatFacets?.userNames ?? []).map((name) => ({
		value: name,
		label: name,
		count: chatFacets?.userNameCounts[name],
	}));
	const sourceOptions = USAGE_SOURCES.map((value) => ({
		value,
		label: sourceLabels[value],
	}));

	return (
		<>
			<MultiSelectFilter
				label={t("Source")}
				icon={Radio}
				options={sourceOptions}
				selectedValues={selectedSources}
				onChange={onSelectedSourcesChange}
			/>
			{showUserControls && (
				<MultiSelectFilter
					label={t("Users")}
					icon={Users}
					options={userOptions}
					selectedValues={selectedUserNames}
					onChange={onSelectedUserNamesChange}
				/>
			)}
		</>
	);
}

type ToggleFilterProps = {
	label: string;
	icon: LucideIcon;
	pressed: boolean;
	onPressedChange: (value: boolean) => void;
};

function ToggleFilter({ label, icon: Icon, pressed, onPressedChange }: ToggleFilterProps) {
	return (
		<Button
			variant='ghost-no-hover'
			size='sm'
			aria-pressed={pressed}
			className={filterButtonClassName(pressed)}
			onClick={() => onPressedChange(!pressed)}
		>
			<Icon className='size-3.5' />
			{label}
		</Button>
	);
}

/** Bordered filter button of the monitoring toolbars, highlighted while its filter is on. */
export function filterButtonClassName(isActive = false): string {
	return cn(
		'h-8 gap-1.5 border px-2.5 text-xs font-normal',
		isActive && 'bg-accent font-medium text-foreground hover:bg-accent dark:hover:bg-accent',
	);
}

type ReplayFiltersProps = {
	chatFacets: ProjectChatReplayFacets | undefined;
	selectedFeedbackStates: ChatReplayFeedbackState[] | undefined;
	onSelectedFeedbackStatesChange: (value: ChatReplayFeedbackState[] | undefined) => void;
	selectedToolStates: ChatReplayToolState[] | undefined;
	onSelectedToolStatesChange: (value: ChatReplayToolState[] | undefined) => void;
};

export function ReplayFilters({
	chatFacets,
	selectedFeedbackStates,
	onSelectedFeedbackStatesChange,
	selectedToolStates,
	onSelectedToolStatesChange,
}: ReplayFiltersProps) {
	const { t } = useLocale();
	const toolStateOptions = CHAT_REPLAY_TOOL_STATES.map((value) => ({
		value,
		label: toolStateLabels[value],
		count: chatFacets?.toolState[value] ?? 0,
	})).filter((option) => option.count > 0);
	const feedbackOptions = CHAT_REPLAY_FEEDBACK_STATES.map((value) => ({
		value,
		label: feedbackStateLabels[value],
	}));

	return (
		<div className='flex flex-wrap items-center gap-2'>
			<MultiSelectFilter
				label={t("Votes")}
				icon={ThumbsUp}
				options={feedbackOptions}
				selectedValues={selectedFeedbackStates}
				onChange={onSelectedFeedbackStatesChange}
			/>
			<MultiSelectFilter
				label={t("Tool state")}
				icon={Wrench}
				options={toolStateOptions}
				selectedValues={selectedToolStates}
				onChange={onSelectedToolStatesChange}
			/>
		</div>
	);
}

type FilterOption<T extends string> = {
	value: T;
	label: string;
	count?: number;
};

type MultiSelectFilterProps<T extends string> = {
	label: string;
	icon: LucideIcon;
	options: FilterOption<T>[];
	selectedValues: T[] | undefined;
	onChange: (value: T[] | undefined) => void;
};

const toolStateLabels: Record<ChatReplayToolState, string> = {
	noToolsUsed: 'No tools used',
	toolsNoErrors: 'Tools, no errors',
	toolsWithErrors: 'Tools with errors',
};

const feedbackStateLabels: Record<ChatReplayFeedbackState, string> = {
	noVotes: 'No votes',
	upvotes: 'Upvotes',
	downvotes: 'Downvotes',
};

const sourceLabels: Record<UsageSource, string> = {
	web: 'Web',
	automationEditor: 'Web (automations)',
	contextEditor: 'Web (context hub)',
	automation: 'Automations',
	slack: 'Slack',
	teams: 'Teams',
	telegram: 'Telegram',
	mattermost: 'Mattermost',
	discord: 'Discord',
	whatsapp: 'WhatsApp',
	admin: 'Admin mode',
	mcp: 'MCP',
	contextRecommendations: 'Context recommendations',
	onboarding: 'Onboarding',
	test: 'Tests',
	storyModel: 'Story models',
};

function MultiSelectFilter<T extends string>({
	label,
	icon: Icon,
	options,
	selectedValues,
	onChange,
}: MultiSelectFilterProps<T>) {
	const { t } = useLocale();
	const allValues = options.map((option) => option.value);
	const committedValues = selectedValues ?? allValues;
	const hasPartialSelection = selectedValues !== undefined && selectedValues.length < allValues.length;

	const [open, setOpen] = useState(false);
	const [checkedValues, setCheckedValues] = useState<T[]>(committedValues);

	const handleOpenChange = (next: boolean) => {
		if (next) {
			setCheckedValues(committedValues);
		}
		setOpen(next);
	};

	/** Applies right away; an empty or complete selection means no filter, while the checks stay as clicked. */
	const selectValues = (values: T[]) => {
		setCheckedValues(values);
		onChange(values.length === 0 || values.length === allValues.length ? undefined : values);
	};

	const toggleValue = (value: T) => {
		selectValues(
			checkedValues.includes(value)
				? checkedValues.filter((candidate) => candidate !== value)
				: [...checkedValues, value],
		);
	};

	return (
		<Popover open={open} onOpenChange={handleOpenChange}>
			<PopoverTrigger asChild>
				<Button
					variant='ghost-no-hover'
					size='sm'
					disabled={options.length === 0}
					className={filterButtonClassName(hasPartialSelection)}
				>
					<Icon className='size-3.5' />
					{t(label)}
					{hasPartialSelection && <span className='text-muted-foreground'>{committedValues.length}</span>}
				</Button>
			</PopoverTrigger>
			<PopoverContent align='start' className='w-64 p-0'>
				<Command>
					<CommandInput placeholder={t('Search {type}...').replace("{type}", t(label))} />
					<MultiSelectActions
						onSelectAll={() => selectValues(allValues)}
						onDeselectAll={() => selectValues([])}
					/>
					<CommandList className='max-h-64 overflow-y-auto p-1'>
						<CommandEmpty className='py-4 text-center text-xs text-muted-foreground'><LocalizedText text={"No matches"} /></CommandEmpty>
						{options.map((option) => (
							<MultiSelectOption
								key={option.value}
								value={option.label}
								label={t(option.label)}
								count={option.count}
								isSelected={checkedValues.includes(option.value)}
								onToggle={() => toggleValue(option.value)}
								onSelectOnly={() => selectValues([option.value])}
							/>
						))}
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}
