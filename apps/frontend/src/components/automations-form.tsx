import { applyAutomationDraftUpdate } from '@nao/shared/automation-draft';
import { formatSlackChannels, getSlackChannelsSaveError, parseSlackChannels } from '@nao/shared/slack-channels';
import { isSameModel } from '@nao/shared/types';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Calendar, Check, ChevronDown, Copy, Mail, Plus, Trash2, Webhook, X } from 'lucide-react';
import { useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import type { AutomationDraft, AutomationDraftUpdate } from '@nao/shared/automation-draft';
import type { McpServerStatus } from '@nao/shared';
import type { AutomationEventTriggers, LlmProvider, NaoEventType } from '@nao/shared/types';
import type { FormEvent, ReactNode, Ref, RefObject } from 'react';
import type { PromptHandle } from 'prompt-mentions';

import { ChatPrompt, DATABASE_MENTION_TRIGGER, SKILL_MENTION_TRIGGER } from '@/components/chat-input-prompt';
import { EmailRecipientsInput } from '@/components/email-recipients-input';
import {
	AutomationPromptResizeHandle,
	getPromptHeightBounds,
	useAutomationPromptHeight,
} from '@/components/automation-prompt-resize-handle';
import GithubIcon from '@/components/icons/github-icon.svg';
import McpIcon from '@/components/icons/model-context-protocol.svg';
import SlackIcon from '@/components/icons/slack.svg';
import { McpServerIcon } from '@/components/mcp-server-icon';
import {
	addNaoEventTrigger,
	canAddNaoEventTrigger,
	NaoEventsSubmenu,
	NaoEventTriggerRows,
} from '@/components/nao-event-triggers';
import { SlackChannelsInput } from '@/components/slack-channels-input';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ErrorMessage } from '@/components/ui/error-message';
import { Input } from '@/components/ui/input';
import { LlmProviderIcon } from '@/components/ui/llm-provider-icon';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { convertCronToUtc } from '@/lib/automation-schedule';
import { describeNaoEventTrigger, getEnabledNaoEvents, NAO_EVENT_LABELS } from '@/lib/automation-triggers';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { useEffectiveUserGroupFeatures } from '@/hooks/use-effective-user-group-features';
import { usePermissions } from '@/hooks/use-permissions';
import { useSession } from '@/lib/auth-client';
import { llmModelValue } from '@/lib/llm-model';
import { describeScheduleCron } from '@/lib/test-schedule-cron';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

type IntegrationConfig = {
	email?: {
		enabled: boolean;
		recipients: string[];
		subject?: string;
	};
	slack?: {
		enabled: boolean;
		channelId: string;
	};
	github?: {
		enabled: boolean;
		repositories: string[];
		actions?: GithubActionsConfig;
	};
};

type GithubActionsConfig = {
	createIssue?: boolean;
	createPullRequest?: boolean;
	addComment?: boolean;
};

type GithubActionKey = keyof GithubActionsConfig;

type GithubMenuItemKey = 'read' | GithubActionKey;

const GITHUB_MENU_ITEMS: Array<{ key: GithubMenuItemKey; label: string; description: string }> = [
	{
		key: 'read',
		label: 'Read repos',
		description: 'Inspect issues, PRs, comments, and files. Always included.',
	},
	{
		key: 'createIssue',
		label: 'Create issues',
		description: 'Open new GitHub issues with a title, body, and optional labels.',
	},
	{
		key: 'createPullRequest',
		label: 'Open pull requests',
		description: 'Open a PR between two existing branches.',
	},
	{
		key: 'addComment',
		label: 'Comment on issues/PRs',
		description: 'Post markdown comments on existing issues or PRs.',
	},
];

const GITHUB_ACTION_LABELS: Record<GithubMenuItemKey, string> = Object.fromEntries(
	GITHUB_MENU_ITEMS.map((item) => [item.key, item.label]),
) as Record<GithubMenuItemKey, string>;

export type AutomationFormValue = {
	title: string;
	prompt: string;
	cron: string;
	scheduleDescription?: string;
	adminMode: boolean;
	modelProvider?: LlmProvider;
	modelId?: string;
	llmConfigId?: string;
	enabled: boolean;
	mcpEnabled: boolean;
	mcpServers?: string[];
	integrations: IntegrationConfig;
	webhookEnabled: boolean;
	eventTriggers: AutomationEventTriggers;
};

/** Lets the editing chat beside the form read the automation and change it. */
export type AutomationFormHandle = {
	getDraft: () => AutomationDraft;
	applyDraftUpdate: (update: AutomationDraftUpdate) => void;
};

type AutomationFormProps = {
	id?: string;
	handleRef?: Ref<AutomationFormHandle>;
	automationId?: string;
	initialValue?: Partial<AutomationFormValue>;
	details?: AutomationDetails;
	submitLabel: string;
	isPending: boolean;
	aside?: ReactNode;
	showSubmitButton?: boolean;
	autoSaveControls?: boolean;
	saveShortcut?: boolean;
	/** Shows the automation without letting the user change it; the sidebar stays interactive. */
	readOnly?: boolean;
	onAdminModeChange?: (adminMode: boolean) => void;
	onDirtyChange?: (isDirty: boolean) => void;
	onSubmit: (value: AutomationFormValue) => Promise<void>;
};

type AutomationDetails = {
	enabled: boolean;
	scheduleDescription?: string | null;
	cron?: string | null;
	timezone?: string | null;
	webhookEnabled?: boolean;
	eventTriggers?: AutomationEventTriggers;
	nextRunAt?: Date | string | null;
	lastRunAt?: Date | string | null;
};

type ScheduleOption = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'custom';

type SchedulePreset = {
	value: Exclude<ScheduleOption, 'custom'>;
	label: string;
	cron: string;
	description: string;
};

type AvailableModel = {
	provider: LlmProvider;
	modelId: string;
	name: string;
	baseUrl: string | null;
	llmConfigId?: string;
	llmConfigName?: string;
};

const defaultModelValue = 'default';
const MODE_MENTION_TRIGGER = '#';
const DEFAULT_SCHEDULE_CRON = '0 9 * * 1';
const DEFAULT_SCHEDULE_DESCRIPTION = 'Every Monday at 9am';
const CUSTOM_SCHEDULE_DESCRIPTION = 'Custom schedule';
const AUTOMATION_DATA_SOURCES = [
	{ value: 'project', label: 'Project data' },
	{ value: 'nao', label: 'Admin data' },
] as const;

const defaultValue: AutomationFormValue = {
	title: '',
	prompt: '',
	cron: '',
	scheduleDescription: undefined,
	adminMode: false,
	modelProvider: undefined,
	modelId: undefined,
	enabled: true,
	mcpEnabled: false,
	mcpServers: undefined,
	integrations: {},
	webhookEnabled: false,
	eventTriggers: {},
};

const schedulePresets: SchedulePreset[] = [
	{ value: 'hourly', label: 'Hourly', cron: '0 * * * *', description: 'Hourly' },
	{ value: 'daily', label: 'Daily', cron: '0 9 * * *', description: 'Daily at 9am' },
	{ value: 'weekdays', label: 'Weekdays', cron: '0 9 * * 1-5', description: 'Weekdays at 9am' },
	{ value: 'weekly', label: 'Weekly', cron: DEFAULT_SCHEDULE_CRON, description: DEFAULT_SCHEDULE_DESCRIPTION },
	{ value: 'monthly', label: 'Monthly', cron: '0 9 1 * *', description: 'Monthly on the 1st at 9am' },
];

export function AutomationForm({
	id,
	handleRef,
	automationId,
	initialValue,
	details,
	submitLabel,
	isPending,
	aside,
	showSubmitButton = true,
	autoSaveControls = false,
	saveShortcut = false,
	readOnly = false,
	onAdminModeChange,
	onDirtyChange,
	onSubmit,
}: AutomationFormProps) {
	const { storyCreationEnabled } = useEffectiveUserGroupFeatures();
	const form = useAutomationFormController({
		handleRef,
		initialValue,
		isPending,
		autoSaveControls,
		saveShortcut,
		onAdminModeChange,
		onDirtyChange,
		onSubmit,
	});

	const hasSidebar = Boolean(details || aside);
	const webhookUrl = buildWebhookUrl(automationId);

	return (
		<div className='@container'>
			<form
				ref={form.formRef}
				id={id}
				onSubmit={form.handleSubmit}
				className={cn(
					'grid gap-6',
					hasSidebar && '@4xl:grid-cols-[minmax(0,1fr)_340px] @6xl:grid-cols-[minmax(0,1fr)_380px]',
				)}
			>
				<fieldset disabled={readOnly} className='grid min-w-0 content-start gap-6'>
					<AutomationTitleField
						value={form.value.title}
						onChange={form.setTitle}
						placeholder={form.titlePlaceholder}
					/>

					<TriggersSection
						cron={form.value.cron}
						hasSchedule={form.hasSchedule}
						scheduleOption={form.scheduleOption}
						onScheduleOptionChange={form.handleScheduleOptionChange}
						onCustomCronChange={form.setCustomCron}
						onAddSchedule={form.handleAddSchedule}
						onRemoveSchedule={form.handleRemoveSchedule}
						webhookEnabled={form.value.webhookEnabled}
						webhookUrl={webhookUrl}
						onAddWebhook={form.handleAddWebhook}
						onRemoveWebhook={form.handleRemoveWebhook}
						eventTriggers={form.value.eventTriggers}
						canUseChatFeedback={form.canUseChatFeedback}
						onAddEventTrigger={form.handleAddEventTrigger}
						onEventTriggersChange={form.handleEventTriggersChange}
						hasError={form.triggerError}
						disabled={form.controlsDisabled}
					/>

					{form.canUseAdminMode && !readOnly && (
						<AutomationDataSourceSection
							adminMode={form.value.adminMode}
							disabled={form.controlsDisabled}
							onChange={form.handleAdminModeChange}
						/>
					)}

					<AgentInstructionsSection
						promptRef={form.promptRef}
						promptValue={form.value.prompt}
						promptHasError={form.promptError}
						storyCreationEnabled={storyCreationEnabled}
						onPromptChange={form.handlePromptChange}
						modelValue={form.selectedModelValue}
						modelName={form.selectedModelName}
						modelConfigName={form.selectedModelConfigName}
						modelProvider={form.value.modelProvider}
						availableModels={form.availableModels}
						onModelChange={form.handleModelChange}
						modelDisabled={form.controlsDisabled}
						email={form.userEmail}
						onInsertPromptTrigger={form.handleInsertPromptTrigger}
						readOnly={readOnly}
					/>

					<ToolsSection
						value={form.value}
						mcpServers={form.mcpServers}
						emailRecipientsError={form.emailRecipientsError}
						onClearEmailRecipientsError={form.clearEmailRecipientsError}
						slackChannelsError={form.slackChannelsError}
						onClearSlackChannelsError={form.clearSlackChannelsError}
						onChange={form.handleValueChange}
						onAutoSaveChange={form.handleControlValueChange}
						disabled={form.controlsDisabled}
					/>

					{!hasSidebar && form.submitError && <ErrorMessage message={form.submitError} />}
					{!hasSidebar && showSubmitButton && (
						<Button
							type='submit'
							variant='primary-gradient'
							disabled={isPending}
							className='justify-self-start'
						>
							{isPending ? 'Saving...' : submitLabel}
						</Button>
					)}
				</fieldset>

				{hasSidebar && (
					<div className='grid content-start gap-4'>
						{details && (
							<AutomationSidebarSection title='Details'>
								<AutomationDetailSummary details={details} />
							</AutomationSidebarSection>
						)}

						{aside}

						{form.submitError && <ErrorMessage message={form.submitError} />}

						{showSubmitButton && (
							<Button type='submit' variant='primary-gradient' disabled={isPending} className='w-full'>
								{isPending ? 'Saving...' : submitLabel}
							</Button>
						)}
					</div>
				)}
			</form>
		</div>
	);
}

function useAutomationFormController({
	handleRef,
	initialValue,
	isPending,
	autoSaveControls,
	saveShortcut,
	onAdminModeChange,
	onDirtyChange,
	onSubmit,
}: Pick<
	AutomationFormProps,
	| 'handleRef'
	| 'initialValue'
	| 'isPending'
	| 'autoSaveControls'
	| 'saveShortcut'
	| 'onAdminModeChange'
	| 'onDirtyChange'
	| 'onSubmit'
>) {
	const initialValueSnapshot = serializeAutomationValue(mergeValue(initialValue));
	const [savedValue, setSavedValue] = useState<AutomationFormValue>(() =>
		deserializeAutomationValue(initialValueSnapshot),
	);
	const [value, setValue] = useState<AutomationFormValue>(savedValue);
	const [scheduleOption, setScheduleOption] = useState<ScheduleOption>(() => inferScheduleOption(savedValue));
	const [hasSchedule, setHasSchedule] = useState<boolean>(() => savedValue.cron.trim().length > 0);
	const [promptError, setPromptError] = useState(false);
	const [triggerError, setTriggerError] = useState(false);
	const [emailRecipientsError, setEmailRecipientsError] = useState<string | null>(null);
	const [slackChannelsError, setSlackChannelsError] = useState<string | null>(null);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const [isAutoSaving, setIsAutoSaving] = useState(false);
	const hasUnreviewedChatChangesRef = useRef(false);
	const formRef = useRef<HTMLFormElement>(null);
	const promptRef = useRef<PromptHandle>(null);
	const autoSaveInFlightRef = useRef(false);
	const { data: session } = useSession();
	const { canViewChatReplay: canUseChatFeedback, canChatWithNaoData: canUseAdminMode } = usePermissions();
	const availableModels = useQuery(trpc.project.listAvailableTranscribeModels.queryOptions());
	const mcpServersQuery = useQuery(trpc.mcp.getUsableServers.queryOptions());
	const isDirty = !areAutomationValuesEqual(value, savedValue);
	const userEmail = session?.user?.email;
	const selectedModel =
		value.modelProvider && value.modelId
			? { provider: value.modelProvider, modelId: value.modelId, llmConfigId: value.llmConfigId }
			: null;
	const selectedAvailableModel = selectedModel
		? availableModels.data?.find((model) => isSameModel(model, selectedModel))
		: undefined;
	const selectedModelValue = selectedModel ? llmModelValue(selectedModel) : defaultModelValue;
	const selectedModelName = selectedAvailableModel?.name ?? value.modelId;
	const selectedModelConfigName = selectedAvailableModel?.llmConfigName;
	const controlsDisabled = isPending || isAutoSaving;
	const titlePlaceholder =
		value.prompt.trim().length > 0 ? 'A title will be generated from your prompt' : 'Untitled automation';

	/** Chat changes stop being unreviewed once the form matches the saved automation again: saved, or reverted. */
	useEffect(() => {
		if (!isDirty) {
			hasUnreviewedChatChangesRef.current = false;
		}
	});

	/**
	 * Follows the saved automation when it changes. A draft holding unreviewed chat changes is kept, since a
	 * refresh (e.g. after a control auto-saved) would otherwise drop them: it stays unsaved against the new value.
	 */
	useEffect(() => {
		const nextValue = deserializeAutomationValue(initialValueSnapshot);
		setSavedValue(nextValue);
		if (hasUnreviewedChatChangesRef.current) {
			return;
		}
		setValue(nextValue);
		setScheduleOption(inferScheduleOption(nextValue));
		setHasSchedule(nextValue.cron.trim().length > 0);
		setPromptError(false);
		setTriggerError(false);
		setEmailRecipientsError(null);
		setSlackChannelsError(null);
		setSubmitError(null);
	}, [initialValueSnapshot]);

	useEffect(() => {
		onDirtyChange?.(isDirty);
	}, [isDirty, onDirtyChange]);

	useImperativeHandle(handleRef, () => ({ getDraft: () => value, applyDraftUpdate }));

	useEffect(() => {
		if (!saveShortcut) {
			return;
		}

		function handleKeyDown(event: KeyboardEvent) {
			const isSaveShortcut =
				event.key.toLowerCase() === 's' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
			if (!isSaveShortcut) {
				return;
			}

			event.preventDefault();
			if (!isDirty || controlsDisabled) {
				return;
			}
			formRef.current?.requestSubmit();
		}

		document.addEventListener('keydown', handleKeyDown, true);
		return () => document.removeEventListener('keydown', handleKeyDown, true);
	}, [controlsDisabled, isDirty, saveShortcut]);

	async function handleSubmit(event: FormEvent) {
		event.preventDefault();
		setSubmitError(null);
		if (!validateValueForSave(value, { focusPrompt: true })) {
			return;
		}

		try {
			await onSubmit(value);
			setSavedValue(value);
		} catch (error) {
			setSubmitError(getSubmitErrorMessage(error));
		}
	}

	function setTitle(title: string) {
		setValue({ ...value, title });
	}

	function setCustomCron(cron: string) {
		setValue({
			...value,
			cron,
			scheduleDescription: CUSTOM_SCHEDULE_DESCRIPTION,
		});
	}

	function handleValueChange(nextValue: AutomationFormValue) {
		setSubmitError(null);
		setValue(nextValue);
	}

	function handlePromptChange(prompt: string) {
		setPromptError(false);
		handleValueChange({ ...value, prompt });
	}

	/** Auto-saving sends the whole form, so it waits for an explicit save while it holds changes made by the chat. */
	function handleControlValueChange(nextValue: AutomationFormValue) {
		handleValueChange(nextValue);
		if (autoSaveControls && !hasUnreviewedChatChangesRef.current) {
			void autoSaveValue(nextValue);
		}
	}

	async function autoSaveValue(nextValue: AutomationFormValue) {
		if (autoSaveInFlightRef.current || !validateValueForSave(nextValue, { focusPrompt: false })) {
			return;
		}

		const previousSavedValue = savedValue;
		autoSaveInFlightRef.current = true;
		setIsAutoSaving(true);
		setSavedValue(nextValue);
		try {
			await onSubmit(nextValue);
			setSavedValue(nextValue);
		} catch (error) {
			setSavedValue(previousSavedValue);
			setSubmitError(getSubmitErrorMessage(error));
		} finally {
			autoSaveInFlightRef.current = false;
			setIsAutoSaving(false);
		}
	}

	function validateValueForSave(nextValue: AutomationFormValue, options: { focusPrompt: boolean }) {
		if (!nextValue.prompt.trim()) {
			setPromptError(true);
			if (options.focusPrompt) {
				promptRef.current?.focus();
			}
			return false;
		}

		if (!hasAnyTrigger(nextValue)) {
			setTriggerError(true);
			return false;
		}

		const nextEmailRecipientsError = getEmailRecipientsError(nextValue.integrations.email);
		if (nextEmailRecipientsError) {
			setEmailRecipientsError(nextEmailRecipientsError);
			return false;
		}

		const nextSlackChannelsError = getSlackIntegrationError(nextValue.integrations.slack);
		if (nextSlackChannelsError) {
			setSlackChannelsError(nextSlackChannelsError);
			return false;
		}

		return true;
	}

	function clearEmailRecipientsError() {
		setEmailRecipientsError(null);
	}

	function clearSlackChannelsError() {
		setSlackChannelsError(null);
	}

	function handleInsertPromptTrigger(trigger: string) {
		promptRef.current?.insertText(trigger);
		requestAnimationFrame(() => promptRef.current?.focus());
	}

	/** Changes from the editing chat are left unsaved, for the user to review in the form. */
	function applyDraftUpdate(update: AutomationDraftUpdate) {
		setSubmitError(null);
		setPromptError(false);
		setTriggerError(false);
		setEmailRecipientsError(null);
		setSlackChannelsError(null);
		hasUnreviewedChatChangesRef.current = true;
		setValue((current) => applyAutomationDraftUpdate(current, update));
		if (update.cron !== undefined) {
			const hasNextSchedule = update.cron.trim().length > 0;
			setHasSchedule(hasNextSchedule);
			setScheduleOption(hasNextSchedule ? getScheduleOption(update.cron) : 'custom');
		}
	}

	function handleAddSchedule() {
		setTriggerError(false);
		setScheduleOption('weekly');
		setHasSchedule(true);
		handleControlValueChange({
			...value,
			cron: DEFAULT_SCHEDULE_CRON,
			scheduleDescription: DEFAULT_SCHEDULE_DESCRIPTION,
		});
	}

	function handleRemoveSchedule() {
		setScheduleOption('custom');
		setHasSchedule(false);
		handleControlValueChange({
			...value,
			cron: '',
			scheduleDescription: undefined,
		});
	}

	function handleAddWebhook() {
		setTriggerError(false);
		handleControlValueChange({ ...value, webhookEnabled: true });
	}

	function handleRemoveWebhook() {
		handleControlValueChange({ ...value, webhookEnabled: false });
	}

	function handleAddEventTrigger(eventType: NaoEventType) {
		setTriggerError(false);
		const eventTriggers = addNaoEventTrigger(value.eventTriggers, eventType, { canUseChatFeedback });
		handleControlValueChange({ ...value, eventTriggers });
	}

	function handleEventTriggersChange(eventTriggers: AutomationEventTriggers) {
		handleControlValueChange({ ...value, eventTriggers });
	}

	function handleScheduleOptionChange(option: ScheduleOption) {
		setTriggerError(false);
		setScheduleOption(option);
		if (option === 'custom') {
			handleControlValueChange({ ...value, scheduleDescription: CUSTOM_SCHEDULE_DESCRIPTION });
			return;
		}

		const preset = getSchedulePreset(option);
		handleControlValueChange({
			...value,
			cron: preset.cron,
			scheduleDescription: preset.description,
		});
	}

	function handleModelChange(modelValue: string) {
		if (modelValue === defaultModelValue) {
			handleControlValueChange({
				...value,
				modelProvider: undefined,
				modelId: undefined,
				llmConfigId: undefined,
			});
			return;
		}

		const model = availableModels.data?.find((item) => llmModelValue(item) === modelValue);
		if (model) {
			handleControlValueChange({
				...value,
				modelProvider: model.provider,
				modelId: model.modelId,
				llmConfigId: model.llmConfigId,
			});
		}
	}

	function handleAdminModeChange(adminMode: boolean) {
		handleControlValueChange({ ...value, adminMode });
		onAdminModeChange?.(adminMode);
	}

	return {
		availableModels: availableModels.data,
		canUseAdminMode,
		canUseChatFeedback,
		clearEmailRecipientsError,
		clearSlackChannelsError,
		controlsDisabled,
		emailRecipientsError,
		formRef,
		handleAddEventTrigger,
		handleAddSchedule,
		handleAddWebhook,
		handleAdminModeChange,
		handleControlValueChange,
		handleEventTriggersChange,
		handleInsertPromptTrigger,
		handleModelChange,
		handlePromptChange,
		handleRemoveSchedule,
		handleRemoveWebhook,
		handleScheduleOptionChange,
		handleSubmit,
		handleValueChange,
		hasSchedule,
		mcpServers: mcpServersQuery.data,
		promptError,
		promptRef,
		scheduleOption,
		selectedModelName,
		selectedModelConfigName,
		selectedModelValue,
		setCustomCron,
		setTitle,
		slackChannelsError,
		submitError,
		titlePlaceholder,
		triggerError,
		userEmail,
		value,
	};
}

function AutomationTitleField({
	value,
	onChange,
	placeholder,
}: {
	value: string;
	onChange: (value: string) => void;
	placeholder: string;
}) {
	return (
		<input
			type='text'
			value={value}
			onChange={(event) => onChange(event.target.value)}
			placeholder={placeholder}
			aria-label='Automation title'
			className='w-full border-none bg-transparent px-0 text-lg font-semibold tracking-tight outline-none placeholder:text-muted-foreground/60 focus:outline-none'
		/>
	);
}

function TriggersSection({
	cron,
	hasSchedule,
	scheduleOption,
	onScheduleOptionChange,
	onCustomCronChange,
	onAddSchedule,
	onRemoveSchedule,
	webhookEnabled,
	webhookUrl,
	onAddWebhook,
	onRemoveWebhook,
	eventTriggers,
	canUseChatFeedback,
	onAddEventTrigger,
	onEventTriggersChange,
	hasError,
	disabled,
}: {
	cron: string;
	hasSchedule: boolean;
	scheduleOption: ScheduleOption;
	onScheduleOptionChange: (option: ScheduleOption) => void;
	onCustomCronChange: (cron: string) => void;
	onAddSchedule: () => void;
	onRemoveSchedule: () => void;
	webhookEnabled: boolean;
	webhookUrl: string | null;
	onAddWebhook: () => void;
	onRemoveWebhook: () => void;
	eventTriggers: AutomationEventTriggers;
	canUseChatFeedback: boolean;
	onAddEventTrigger: (eventType: NaoEventType) => void;
	onEventTriggersChange: (eventTriggers: AutomationEventTriggers) => void;
	hasError: boolean;
	disabled: boolean;
}) {
	const canAddTrigger =
		!hasSchedule || !webhookEnabled || canAddNaoEventTrigger(eventTriggers, { canUseChatFeedback });

	return (
		<section className='grid gap-1.5'>
			<label className='text-sm font-medium'>Triggers</label>
			<div
				className={cn(
					'grid gap-1 rounded-xl border bg-background/60 p-1',
					hasError && 'border-destructive ring-1 ring-destructive/20',
				)}
			>
				{hasSchedule && (
					<ScheduleTriggerRow
						cron={cron}
						scheduleOption={scheduleOption}
						onScheduleOptionChange={onScheduleOptionChange}
						onCustomCronChange={onCustomCronChange}
						onRemove={onRemoveSchedule}
						disabled={disabled}
					/>
				)}
				{webhookEnabled && (
					<WebhookTriggerRow url={webhookUrl} onRemove={onRemoveWebhook} disabled={disabled} />
				)}
				<NaoEventTriggerRows
					eventTriggers={eventTriggers}
					context={{ canUseChatFeedback }}
					onChange={onEventTriggersChange}
					disabled={disabled}
				/>
				{canAddTrigger && (
					<AddTriggerMenu
						scheduleAdded={hasSchedule}
						webhookAdded={webhookEnabled}
						eventTriggers={eventTriggers}
						canUseChatFeedback={canUseChatFeedback}
						onAddSchedule={onAddSchedule}
						onAddWebhook={onAddWebhook}
						onAddEventTrigger={onAddEventTrigger}
						disabled={disabled}
					/>
				)}
			</div>
			{hasError && <p className='text-sm text-destructive'>Add at least one trigger.</p>}
		</section>
	);
}

function ScheduleTriggerRow({
	cron,
	scheduleOption,
	onScheduleOptionChange,
	onCustomCronChange,
	onRemove,
	disabled,
}: {
	cron: string;
	scheduleOption: ScheduleOption;
	onScheduleOptionChange: (option: ScheduleOption) => void;
	onCustomCronChange: (cron: string) => void;
	onRemove: () => void;
	disabled: boolean;
}) {
	return (
		<div className='grid gap-1.5 rounded-lg px-2 py-1.5'>
			<div className='flex items-center justify-between gap-3'>
				<div className='flex min-w-0 items-center gap-2'>
					<Calendar className='size-4 shrink-0 text-muted-foreground' />
					<span className='text-sm font-medium'>On schedule</span>
				</div>
				<div className='flex items-center gap-1'>
					<Select
						value={scheduleOption}
						onValueChange={(option) => onScheduleOptionChange(option as ScheduleOption)}
						disabled={disabled}
					>
						<SelectTrigger
							variant='ghost'
							size='sm'
							className='min-w-0 max-w-40 justify-end px-2 text-right'
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{schedulePresets.map((preset) => (
								<SelectItem key={preset.value} value={preset.value}>
									{preset.label}
								</SelectItem>
							))}
							<SelectItem value='custom'>Custom</SelectItem>
						</SelectContent>
					</Select>
					<button
						type='button'
						onClick={onRemove}
						disabled={disabled}
						aria-label='Remove schedule trigger'
						className='inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50'
					>
						<Trash2 className='size-3.5' />
					</button>
				</div>
			</div>

			{scheduleOption === 'custom' && (
				<Input
					value={cron}
					onChange={(event) => onCustomCronChange(event.target.value)}
					placeholder='0 9 * * 1'
					className='h-8'
				/>
			)}
		</div>
	);
}

function WebhookTriggerRow({
	url,
	onRemove,
	disabled,
}: {
	url: string | null;
	onRemove: () => void;
	disabled: boolean;
}) {
	return (
		<div className='grid gap-1.5 rounded-lg px-2 py-1.5'>
			<div className='flex items-center justify-between gap-3'>
				<div className='flex min-w-0 items-center gap-2'>
					<Webhook className='size-4 shrink-0 text-muted-foreground' />
					<span className='text-sm font-medium'>Via webhook</span>
				</div>
				<button
					type='button'
					onClick={onRemove}
					disabled={disabled}
					aria-label='Remove webhook trigger'
					className='inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50'
				>
					<Trash2 className='size-3.5' />
				</button>
			</div>
			{url ? (
				<WebhookDetails url={url} />
			) : (
				<p className='text-xs text-muted-foreground'>
					Save the automation to get its webhook URL and an example request.
				</p>
			)}
		</div>
	);
}

function WebhookDetails({ url }: { url: string }) {
	const curlCommand = `curl -X POST ${url} \\\n  -H "Authorization: Bearer <your-api-key>"`;

	return (
		<div className='grid gap-2'>
			<CopyableField label='POST endpoint' value={url} ariaLabel='Webhook URL' />
			<CopyableField label='Example request' value={curlCommand} ariaLabel='Webhook example request' multiline />
			<p className='text-xs text-muted-foreground'>
				Send a POST request with an organization API key. Create one under{' '}
				<a href='/settings/organization' className='font-medium text-primary underline underline-offset-2'>
					Settings → Organization
				</a>
				.
			</p>
		</div>
	);
}

function CopyableField({
	label,
	value,
	ariaLabel,
	multiline = false,
}: {
	label: string;
	value: string;
	ariaLabel: string;
	multiline?: boolean;
}) {
	const { isCopied, copy } = useCopyToClipboard();

	return (
		<div className='rounded-md border border-border overflow-hidden bg-muted'>
			<div className='flex items-center justify-between gap-2 border-b border-border bg-muted/60 px-2 py-1'>
				<span className='text-[0.7rem] text-muted-foreground'>{label}</span>
				<button
					type='button'
					onClick={() => copy(value).catch(() => undefined)}
					aria-label={`Copy ${ariaLabel}`}
					className='inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.7rem] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
				>
					{isCopied ? <Check className='size-3 text-green-500' /> : <Copy className='size-3' />}
					{isCopied ? 'Copied' : 'Copy'}
				</button>
			</div>
			<pre
				className={cn(
					'overflow-x-auto px-2 py-1.5 text-xs',
					multiline ? 'whitespace-pre' : 'whitespace-nowrap',
				)}
			>
				<code>{value}</code>
			</pre>
		</div>
	);
}

function AddTriggerMenu({
	scheduleAdded,
	webhookAdded,
	eventTriggers,
	canUseChatFeedback,
	onAddSchedule,
	onAddWebhook,
	onAddEventTrigger,
	disabled,
}: {
	scheduleAdded: boolean;
	webhookAdded: boolean;
	eventTriggers: AutomationEventTriggers;
	canUseChatFeedback: boolean;
	onAddSchedule: () => void;
	onAddWebhook: () => void;
	onAddEventTrigger: (eventType: NaoEventType) => void;
	disabled: boolean;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type='button'
					disabled={disabled}
					className='inline-flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground disabled:opacity-50'
				>
					<Plus className='size-4' />
					<span>Add Trigger</span>
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='start' className='w-auto min-w-44'>
				<DropdownMenuItem onSelect={onAddSchedule} disabled={scheduleAdded}>
					<Calendar className='size-4' />
					<span>On schedule</span>
					{scheduleAdded && <span className='ml-auto text-xs text-muted-foreground'>Added</span>}
				</DropdownMenuItem>
				<DropdownMenuItem onSelect={onAddWebhook} disabled={webhookAdded}>
					<Webhook className='size-4' />
					<span>Via webhook</span>
					{webhookAdded && <span className='ml-auto text-xs text-muted-foreground'>Added</span>}
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<NaoEventsSubmenu
					eventTriggers={eventTriggers}
					context={{ canUseChatFeedback }}
					onAdd={onAddEventTrigger}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function AutomationDataSourceSection({
	adminMode,
	disabled,
	onChange,
}: {
	adminMode: boolean;
	disabled: boolean;
	onChange: (adminMode: boolean) => void;
}) {
	const labelId = useId();
	const valueId = useId();
	const selectedSource = adminMode ? AUTOMATION_DATA_SOURCES[1] : AUTOMATION_DATA_SOURCES[0];

	return (
		<section className='grid gap-1.5'>
			<label id={labelId} className='text-sm font-medium'>
				Data source
			</label>
			<div className='rounded-xl border bg-background/60 p-1'>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<button
							type='button'
							aria-labelledby={`${labelId} ${valueId}`}
							disabled={disabled}
							className='inline-flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-sm font-medium transition-colors hover:bg-muted/40 disabled:opacity-50'
						>
							<span id={valueId}>{selectedSource.label}</span>
							<ChevronDown className='size-4 text-muted-foreground' />
						</button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align='start' className='w-auto min-w-44'>
						{AUTOMATION_DATA_SOURCES.map((source) => {
							const isSelected = source.value === selectedSource.value;
							return (
								<DropdownMenuItem
									key={source.value}
									onSelect={() => {
										onChange(source.value === 'nao');
									}}
									disabled={isSelected}
								>
									<span>{source.label}</span>
									{isSelected && (
										<span className='ml-auto text-xs text-muted-foreground'>Selected</span>
									)}
								</DropdownMenuItem>
							);
						})}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</section>
	);
}

function AgentInstructionsSection({
	promptRef,
	promptValue,
	promptHasError,
	storyCreationEnabled,
	onPromptChange,
	modelValue,
	modelName,
	modelConfigName,
	modelProvider,
	availableModels,
	onModelChange,
	modelDisabled,
	email,
	onInsertPromptTrigger,
	readOnly,
}: {
	promptRef: RefObject<PromptHandle | null>;
	promptValue: string;
	promptHasError: boolean;
	storyCreationEnabled: boolean;
	onPromptChange: (value: string) => void;
	modelValue: string;
	modelName: string | undefined;
	modelConfigName: string | undefined;
	modelProvider: LlmProvider | undefined;
	availableModels: AvailableModel[] | undefined;
	onModelChange: (modelValue: string) => void;
	modelDisabled: boolean;
	email?: string;
	onInsertPromptTrigger: (trigger: string) => void;
	readOnly: boolean;
}) {
	if (readOnly) {
		return (
			<section className='grid gap-2'>
				<h2 className='text-sm font-medium'>Agent instructions</h2>
				<p className='rounded-xl border bg-background/60 p-3 text-sm whitespace-pre-wrap'>{promptValue}</p>
			</section>
		);
	}
	return (
		<section className='grid gap-2'>
			<label className='text-sm font-medium'>Agent instructions</label>
			<AutomationPromptInput
				promptRef={promptRef}
				value={promptValue}
				hasError={promptHasError}
				storyCreationEnabled={storyCreationEnabled}
				onChange={onPromptChange}
				footer={
					<AutomationModelSelect
						value={modelValue}
						modelName={modelName}
						modelConfigName={modelConfigName}
						provider={modelProvider}
						availableModels={availableModels}
						onChange={onModelChange}
						disabled={modelDisabled}
					/>
				}
			/>
			<PromptMentionHints
				email={email}
				storyCreationEnabled={storyCreationEnabled}
				onInsertTrigger={onInsertPromptTrigger}
			/>
		</section>
	);
}

function AutomationPromptInput({
	promptRef,
	value,
	hasError,
	storyCreationEnabled,
	onChange,
	footer,
}: {
	promptRef: RefObject<PromptHandle | null>;
	value: string;
	hasError: boolean;
	storyCreationEnabled: boolean;
	onChange: (value: string) => void;
	footer?: ReactNode;
}) {
	const lastPromptValueRef = useRef(value);
	const promptCardRef = useRef<HTMLDivElement>(null);
	const promptHeight = useAutomationPromptHeight();
	const { minHeight, maxHeight } = getPromptHeightBounds(promptHeight.height);

	useEffect(() => {
		const prompt = promptRef.current;
		if (!prompt || value === lastPromptValueRef.current) {
			return;
		}
		if (prompt.getValue() !== value) {
			prompt.clear();
			if (value) {
				prompt.insertText(value);
			}
		}
		lastPromptValueRef.current = value;
	}, [promptRef, value]);

	function handleChange(nextValue: string) {
		lastPromptValueRef.current = nextValue;
		onChange(nextValue);
	}

	return (
		<>
			<div
				ref={promptCardRef}
				aria-invalid={hasError}
				className={cn(
					'group/prompt relative rounded-xl border bg-background/60',
					hasError && 'border-destructive ring-1 ring-destructive/20',
				)}
			>
				<ChatPrompt
					promptRef={promptRef}
					initialValue={value}
					placeholder='Type @ for tools, / for commands...'
					minHeight={minHeight}
					maxHeight={maxHeight}
					growWithContent
					submitOnEnter={false}
					storyCreationEnabled={storyCreationEnabled}
					onChange={handleChange}
				/>
				{footer && <div className='flex items-center justify-between gap-2 px-3 pb-2.5'>{footer}</div>}
				<AutomationPromptResizeHandle
					{...promptHeight}
					measureEditorHeight={() => measurePromptEditorHeight(promptCardRef.current)}
				/>
			</div>
			{hasError && <p className='text-sm text-destructive'>Prompt is required.</p>}
		</>
	);
}

function measurePromptEditorHeight(promptCard: HTMLDivElement | null): number {
	return promptCard?.querySelector('.prompt-input')?.getBoundingClientRect().height ?? 0;
}

function AutomationModelSelect({
	value,
	modelName,
	modelConfigName,
	provider,
	availableModels,
	onChange,
	disabled,
}: {
	value: string;
	modelName: string | undefined;
	modelConfigName: string | undefined;
	provider: LlmProvider | undefined;
	availableModels: AvailableModel[] | undefined;
	onChange: (modelValue: string) => void;
	disabled: boolean;
}) {
	return (
		<Select value={value} onValueChange={onChange} disabled={disabled}>
			<SelectTrigger
				variant='ghost'
				size='sm'
				className='h-7 min-w-0 max-w-48 gap-1.5 px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground'
			>
				<SelectValue>
					<div className='flex min-w-0 items-center gap-1.5'>
						{provider && (
							<LlmProviderIcon
								provider={provider}
								baseUrl={availableModels?.find((m) => m.provider === provider)?.baseUrl}
								className='size-3.5'
							/>
						)}
						<span className='truncate'>{modelName ?? 'Default model'}</span>
						{modelConfigName && <span className='truncate text-muted-foreground'>{modelConfigName}</span>}
					</div>
				</SelectValue>
			</SelectTrigger>
			<SelectContent align='start'>
				<SelectItem value={defaultModelValue}>Default model</SelectItem>
				{availableModels?.map((model) => (
					<SelectItem key={llmModelValue(model)} value={llmModelValue(model)}>
						<LlmProviderIcon provider={model.provider} baseUrl={model.baseUrl} className='size-4' />
						{model.name}
						{model.llmConfigName && <span className='text-muted-foreground'>{model.llmConfigName}</span>}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function PromptMentionHints({
	onInsertTrigger,
	email,
	storyCreationEnabled,
}: {
	onInsertTrigger: (trigger: string) => void;
	email?: string;
	storyCreationEnabled: boolean;
}) {
	return (
		<>
			<p className='flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground'>
				<span>Use</span>
				<PromptTriggerButton
					trigger={DATABASE_MENTION_TRIGGER}
					label='table context'
					onClick={onInsertTrigger}
				/>
				<span>for table context,</span>
				<PromptTriggerButton trigger={SKILL_MENTION_TRIGGER} label='skills' onClick={onInsertTrigger} />
				<span>{storyCreationEnabled ? 'for skills, or' : 'for skills.'}</span>
				{storyCreationEnabled && (
					<>
						<PromptTriggerButton trigger={MODE_MENTION_TRIGGER} label='modes' onClick={onInsertTrigger} />
						<span>for modes.</span>
					</>
				)}
			</p>
			<p className='text-xs text-muted-foreground'>
				The LLM knows your email address{email ? ` (${email})` : ''}, so you can say "send an email to me".
			</p>
			<p className='text-xs text-muted-foreground'>
				Automations have access to their previous run history to avoid repeating work when asked.
			</p>
		</>
	);
}

function PromptTriggerButton({
	trigger,
	label,
	onClick,
}: {
	trigger: string;
	label: string;
	onClick: (trigger: string) => void;
}) {
	return (
		<button
			type='button'
			aria-label={`Insert ${trigger} for ${label}`}
			onClick={() => onClick(trigger)}
			className='rounded border bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:bg-muted'
		>
			{trigger}
		</button>
	);
}

function ToolsSection({
	value,
	mcpServers,
	emailRecipientsError,
	onClearEmailRecipientsError,
	slackChannelsError,
	onClearSlackChannelsError,
	onChange,
	onAutoSaveChange,
	disabled,
}: {
	value: AutomationFormValue;
	mcpServers: McpServerStatus[] | undefined;
	emailRecipientsError: string | null;
	onClearEmailRecipientsError: () => void;
	slackChannelsError: string | null;
	onClearSlackChannelsError: () => void;
	onChange: (value: AutomationFormValue) => void;
	onAutoSaveChange: (value: AutomationFormValue) => void;
	disabled: boolean;
}) {
	const email = value.integrations.email ?? { enabled: false, recipients: [] };
	const slack = value.integrations.slack ?? { enabled: false, channelId: '' };
	const github = value.integrations.github ?? { enabled: false, repositories: [] };
	const availableServers = mcpServers ?? [];
	const selectedMcpServers = value.mcpEnabled ? (value.mcpServers ?? availableServers.map((s) => s.name)) : [];

	const githubIntegration = useGithubIntegration({ github, value, onAutoSaveChange });

	const addedTools: AddedTool[] = [];
	if (email.enabled) {
		addedTools.push({ key: 'email', kind: 'integration', type: 'email' });
	}
	if (slack.enabled) {
		addedTools.push({ key: 'slack', kind: 'integration', type: 'slack' });
	}
	if (github.enabled) {
		addedTools.push({ key: 'github', kind: 'integration', type: 'github' });
	}
	if (value.mcpEnabled) {
		for (const server of availableServers) {
			if (selectedMcpServers.includes(server.name)) {
				addedTools.push({ key: `mcp:${server.name}`, kind: 'mcp', serverName: server.name });
			}
		}
	}

	function setEmailEnabled(enabled: boolean) {
		onClearEmailRecipientsError();
		onAutoSaveChange({
			...value,
			integrations: { ...value.integrations, email: { ...email, enabled } },
		});
	}

	function setSlackEnabled(enabled: boolean) {
		onClearSlackChannelsError();
		onAutoSaveChange({
			...value,
			integrations: { ...value.integrations, slack: { ...slack, enabled } },
		});
	}

	function addMcpServer(serverName: string) {
		const nextServers = [...new Set([...selectedMcpServers, serverName])];
		onAutoSaveChange({ ...value, mcpEnabled: true, mcpServers: nextServers });
	}

	function removeMcpServer(serverName: string) {
		const nextServers = selectedMcpServers.filter((name) => name !== serverName);
		onAutoSaveChange({
			...value,
			mcpEnabled: nextServers.length > 0,
			mcpServers: nextServers,
		});
	}

	return (
		<section className='grid gap-1.5'>
			<label className='text-sm font-medium'>Tools</label>
			<div className='grid gap-1 rounded-xl border bg-background/60 p-1'>
				{addedTools.map((tool) => (
					<ToolRow
						key={tool.key}
						tool={tool}
						value={value}
						emailRecipientsError={emailRecipientsError}
						onClearEmailRecipientsError={onClearEmailRecipientsError}
						slackChannelsError={slackChannelsError}
						onClearSlackChannelsError={onClearSlackChannelsError}
						onChange={onChange}
						onRemoveEmail={() => setEmailEnabled(false)}
						onRemoveSlack={() => setSlackEnabled(false)}
						onRemoveGithub={() => githubIntegration.onEnabledChange(false)}
						onRemoveGithubAction={githubIntegration.onRemoveAction}
						onRemoveMcpServer={removeMcpServer}
						githubDescription={githubIntegration.description}
						githubActiveItems={githubIntegration.activeItems}
						disabled={disabled}
					/>
				))}
				<AddToolMenu
					emailEnabled={email.enabled}
					slackEnabled={slack.enabled}
					githubState={githubIntegration.state}
					githubActiveItems={githubIntegration.activeItems}
					mcpServers={availableServers}
					selectedMcpServers={selectedMcpServers}
					onAddEmail={() => setEmailEnabled(true)}
					onAddSlack={() => setSlackEnabled(true)}
					onAddGithubItem={githubIntegration.onAddItem}
					onAddMcpServer={addMcpServer}
					disabled={disabled}
				/>
			</div>
		</section>
	);
}

type AddedTool =
	| { key: string; kind: 'integration'; type: 'email' | 'slack' | 'github' }
	| { key: string; kind: 'mcp'; serverName: string };

function ToolRow({
	tool,
	value,
	emailRecipientsError,
	onClearEmailRecipientsError,
	slackChannelsError,
	onClearSlackChannelsError,
	onChange,
	onRemoveEmail,
	onRemoveSlack,
	onRemoveGithub,
	onRemoveGithubAction,
	onRemoveMcpServer,
	githubDescription,
	githubActiveItems,
	disabled,
}: {
	tool: AddedTool;
	value: AutomationFormValue;
	emailRecipientsError: string | null;
	onClearEmailRecipientsError: () => void;
	slackChannelsError: string | null;
	onClearSlackChannelsError: () => void;
	onChange: (value: AutomationFormValue) => void;
	onRemoveEmail: () => void;
	onRemoveSlack: () => void;
	onRemoveGithub: () => void;
	onRemoveGithubAction: (key: GithubActionKey) => void;
	onRemoveMcpServer: (serverName: string) => void;
	githubDescription: ReactNode;
	githubActiveItems: GithubMenuItemKey[];
	disabled: boolean;
}) {
	if (tool.kind === 'mcp') {
		return (
			<ToolRowShell
				icon={<McpServerIcon server={tool.serverName} className='size-4' />}
				title={tool.serverName}
				onRemove={() => onRemoveMcpServer(tool.serverName)}
				disabled={disabled}
			/>
		);
	}

	if (tool.type === 'email') {
		const email = value.integrations.email ?? { enabled: false, recipients: [] };
		return (
			<ToolRowShell
				icon={<Mail className='size-4 text-muted-foreground' />}
				title='Email'
				onRemove={onRemoveEmail}
				disabled={disabled}
			>
				<div className='grid gap-1.5'>
					<EmailRecipientsInput
						recipients={email.recipients}
						error={emailRecipientsError}
						disabled={disabled}
						onChange={(recipients) => {
							onClearEmailRecipientsError();
							onChange({
								...value,
								integrations: {
									...value.integrations,
									email: { ...email, recipients },
								},
							});
						}}
					/>
					{emailRecipientsError && (
						<p id='automation-email-recipients-error' className='text-xs text-destructive'>
							{emailRecipientsError}
						</p>
					)}
					<Input
						className='h-8 dark:bg-transparent'
						placeholder='Override subject'
						value={email.subject ?? ''}
						onChange={(event) =>
							onChange({
								...value,
								integrations: {
									...value.integrations,
									email: { ...email, subject: event.target.value },
								},
							})
						}
					/>
				</div>
			</ToolRowShell>
		);
	}

	if (tool.type === 'slack') {
		const slack = value.integrations.slack ?? { enabled: false, channelId: '' };
		return (
			<ToolRowShell
				icon={<SlackIcon className='size-4' />}
				title='Slack'
				onRemove={onRemoveSlack}
				disabled={disabled}
			>
				<SlackChannelsInput
					channels={parseSlackChannels(slack.channelId)}
					saveError={slackChannelsError}
					disabled={disabled}
					onChange={(channels) => {
						onClearSlackChannelsError();
						onChange({
							...value,
							integrations: {
								...value.integrations,
								slack: { ...slack, channelId: formatSlackChannels(channels) },
							},
						});
					}}
				/>
			</ToolRowShell>
		);
	}

	const github = value.integrations.github ?? { enabled: false, repositories: [] };

	return (
		<ToolRowShell
			icon={<GithubIcon className='size-4 text-muted-foreground' />}
			title='GitHub'
			description={githubDescription}
			onRemove={onRemoveGithub}
			disabled={disabled}
		>
			<div className='grid gap-2'>
				<Input
					className='h-8'
					placeholder='Allowed repos, comma separated. Leave empty to allow all connected repos.'
					value={github.repositories.join(', ')}
					onChange={(event) =>
						onChange({
							...value,
							integrations: {
								...value.integrations,
								github: { ...github, repositories: splitCommaList(event.target.value) },
							},
						})
					}
				/>
				<GithubActiveItemsList items={githubActiveItems} onRemove={onRemoveGithubAction} disabled={disabled} />
			</div>
		</ToolRowShell>
	);
}

function GithubActiveItemsList({
	items,
	onRemove,
	disabled,
}: {
	items: GithubMenuItemKey[];
	onRemove: (key: GithubActionKey) => void;
	disabled: boolean;
}) {
	if (items.length === 0) {
		return null;
	}

	return (
		<div className='flex flex-wrap items-center gap-1'>
			{items.map((key) => {
				const isRead = key === 'read';
				return (
					<span
						key={key}
						className='inline-flex items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 text-xs text-foreground'
					>
						<span>{GITHUB_ACTION_LABELS[key]}</span>
						{!isRead && (
							<button
								type='button'
								onClick={() => onRemove(key)}
								disabled={disabled}
								aria-label={`Remove ${GITHUB_ACTION_LABELS[key]}`}
								className='inline-flex size-3.5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50'
							>
								<X className='size-3' />
							</button>
						)}
					</span>
				);
			})}
		</div>
	);
}

function ToolRowShell({
	icon,
	title,
	description,
	onRemove,
	disabled,
	children,
}: {
	icon: ReactNode;
	title: string;
	description?: ReactNode;
	onRemove: () => void;
	disabled: boolean;
	children?: ReactNode;
}) {
	return (
		<div className='grid gap-1 rounded-lg px-2 py-1.5'>
			<div className='flex items-center justify-between gap-3'>
				<div className='flex min-w-0 items-center gap-2'>
					{icon}
					<span className='truncate text-sm font-medium'>{title}</span>
				</div>
				<button
					type='button'
					onClick={onRemove}
					disabled={disabled}
					aria-label={`Remove ${title}`}
					className='inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50'
				>
					<Trash2 className='size-3.5' />
				</button>
			</div>
			{description && <div className='text-xs text-muted-foreground'>{description}</div>}
			{children}
		</div>
	);
}

function AddToolMenu({
	emailEnabled,
	slackEnabled,
	githubState,
	githubActiveItems,
	mcpServers,
	selectedMcpServers,
	onAddEmail,
	onAddSlack,
	onAddGithubItem,
	onAddMcpServer,
	disabled,
}: {
	emailEnabled: boolean;
	slackEnabled: boolean;
	githubState: GithubMenuState;
	githubActiveItems: GithubMenuItemKey[];
	mcpServers: McpServerStatus[];
	selectedMcpServers: string[];
	onAddEmail: () => void;
	onAddSlack: () => void;
	onAddGithubItem: (key: GithubMenuItemKey) => void;
	onAddMcpServer: (serverName: string) => void;
	disabled: boolean;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type='button'
					disabled={disabled}
					className='inline-flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground disabled:opacity-50'
				>
					<Plus className='size-4' />
					<span>Add Tool or MCP</span>
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='start' className='w-auto min-w-44'>
				<DropdownMenuLabel>Messaging</DropdownMenuLabel>
				<DropdownMenuItem onSelect={onAddEmail} disabled={emailEnabled}>
					<Mail className='size-4' />
					<span>Email</span>
					{emailEnabled && <span className='ml-auto text-xs text-muted-foreground'>Added</span>}
				</DropdownMenuItem>
				<DropdownMenuItem onSelect={onAddSlack} disabled={slackEnabled}>
					<SlackIcon className='size-4' />
					<span>Slack</span>
					{slackEnabled && <span className='ml-auto text-xs text-muted-foreground'>Added</span>}
				</DropdownMenuItem>

				<DropdownMenuSeparator />
				<DropdownMenuLabel>Code</DropdownMenuLabel>
				<GithubSubMenu state={githubState} activeItems={githubActiveItems} onAddItem={onAddGithubItem} />

				<DropdownMenuSeparator />
				<DropdownMenuLabel>MCP</DropdownMenuLabel>
				<McpSubMenu
					mcpServers={mcpServers}
					selectedMcpServers={selectedMcpServers}
					onAddMcpServer={onAddMcpServer}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function GithubSubMenu({
	state,
	activeItems,
	onAddItem,
}: {
	state: GithubMenuState;
	activeItems: GithubMenuItemKey[];
	onAddItem: (key: GithubMenuItemKey) => void;
}) {
	if (state !== 'ready') {
		return (
			<DropdownMenuItem onSelect={() => onAddItem('read')} disabled={state !== 'needs-connect'}>
				<GithubIcon className='size-4' />
				<span>GitHub</span>
				<GithubMenuItemBadge state={state} />
			</DropdownMenuItem>
		);
	}

	const activeSet = new Set(activeItems);
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger>
				<GithubIcon className='size-4' />
				<span>GitHub</span>
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent sideOffset={6} alignOffset={-5} className='w-72'>
				{GITHUB_MENU_ITEMS.map((item) => {
					const isAdded = activeSet.has(item.key);
					return (
						<DropdownMenuItem key={item.key} onSelect={() => onAddItem(item.key)} disabled={isAdded}>
							<div className='grid gap-0.5'>
								<span>{item.label}</span>
								<span className='text-xs text-muted-foreground'>{item.description}</span>
							</div>
							{isAdded && <span className='ml-auto text-xs text-muted-foreground'>Added</span>}
						</DropdownMenuItem>
					);
				})}
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}

function GithubMenuItemBadge({ state }: { state: GithubMenuState }) {
	if (state === 'unconfigured') {
		return <span className='ml-auto text-xs text-muted-foreground'>Not configured</span>;
	}
	if (state === 'loading') {
		return <span className='ml-auto text-xs text-muted-foreground'>Checking...</span>;
	}
	if (state === 'needs-connect') {
		return <span className='ml-auto text-xs text-primary'>Connect</span>;
	}
	return null;
}

function McpSubMenu({
	mcpServers,
	selectedMcpServers,
	onAddMcpServer,
}: {
	mcpServers: McpServerStatus[];
	selectedMcpServers: string[];
	onAddMcpServer: (serverName: string) => void;
}) {
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger>
				<McpIcon className='size-4' />
				<span>MCP server</span>
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent sideOffset={6} alignOffset={-5} className='w-auto min-w-36'>
				{mcpServers.length === 0 && (
					<DropdownMenuItem disabled>
						<span className='text-xs text-muted-foreground'>No MCP servers configured</span>
					</DropdownMenuItem>
				)}
				{mcpServers.map((server) => {
					const isAdded = selectedMcpServers.includes(server.name);
					return (
						<DropdownMenuItem
							key={server.name}
							onSelect={() => onAddMcpServer(server.name)}
							disabled={isAdded}
						>
							<McpServerIcon server={server.name} className='size-4' />
							<span className='truncate'>{server.name}</span>
							<span className='ml-auto text-xs text-muted-foreground'>
								{isAdded
									? 'Added'
									: server.error
										? 'Error'
										: `${server.enabledToolCount} ${server.enabledToolCount === 1 ? 'tool' : 'tools'}`}
							</span>
						</DropdownMenuItem>
					);
				})}
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}

function AutomationDetailSummary({ details }: { details: AutomationDetails }) {
	const hasSchedule = Boolean(details.cron);
	const isPaused = !details.enabled;

	return (
		<div className='grid gap-2 rounded-lg'>
			<DetailRow label='Status' value={isPaused ? 'Paused' : 'Enabled'} />
			{details.cron ? (
				<ScheduleDetailRow
					cron={details.cron}
					description={details.scheduleDescription}
					timezone={details.timezone}
					nextRunAt={details.nextRunAt}
				/>
			) : (
				<DetailRow label='Schedule' value='No schedule' />
			)}
			{hasSchedule && (
				<DetailRow
					label='Next run (your time)'
					value={details.enabled ? formatDateTime(details.nextRunAt) : '-'}
				/>
			)}
			<DetailRow label='Webhook trigger' value={webhookTriggerLabel(details.webhookEnabled, isPaused)} />
			{getEnabledNaoEvents(details.eventTriggers ?? {}).map((eventType) => (
				<DetailRow
					key={eventType}
					label={`${NAO_EVENT_LABELS[eventType]} trigger`}
					value={isPaused ? 'Paused' : describeNaoEventTrigger(eventType, details.eventTriggers ?? {})}
				/>
			))}
			<DetailRow label='Last run (your time)' value={formatDateTime(details.lastRunAt)} />
		</div>
	);
}

function webhookTriggerLabel(webhookEnabled: boolean | undefined, isPaused: boolean): string {
	if (!webhookEnabled) {
		return 'Disabled';
	}
	return isPaused ? 'Paused' : 'Enabled';
}

/** Shown in UTC, and in the timezone of the server, which runs the cron, once clicked. */
function ScheduleDetailRow({
	cron,
	description,
	timezone,
	nextRunAt,
}: {
	cron: string;
	description?: string | null;
	timezone?: string | null;
	nextRunAt?: Date | string | null;
}) {
	const [isServerTime, setIsServerTime] = useState(false);
	const serverTimeValue = description || cron;
	const utcCron = timezone ? convertCronToUtc(cron, timezone, getUpcomingDate(nextRunAt)) : null;

	if (!timezone || !utcCron) {
		return <DetailRow label='Schedule (server time)' value={serverTimeValue} />;
	}

	return (
		<div className='flex items-center justify-between gap-3 text-sm'>
			<span className='text-muted-foreground'>{isServerTime ? 'Schedule (server time)' : 'Schedule (UTC)'}</span>
			<SimpleTooltip
				content={
					isServerTime
						? `Server time is ${timezone}. Click to show in UTC.`
						: `Click to show in server time (${timezone}).`
				}
			>
				<button
					type='button'
					className='cursor-pointer text-right font-medium underline decoration-muted-foreground/50 decoration-dotted underline-offset-4'
					onClick={() => setIsServerTime(!isServerTime)}
				>
					{isServerTime ? serverTimeValue : describeScheduleCron(utcCron)}
				</button>
			</SimpleTooltip>
		</div>
	);
}

/** A paused automation keeps the next run it had when paused, which can be long past. */
function getUpcomingDate(nextRunAt: Date | string | null | undefined): Date {
	const now = new Date();
	const nextRun = nextRunAt ? new Date(nextRunAt) : now;
	return nextRun > now ? nextRun : now;
}

function DetailRow({ label, value }: { label: string; value: string }) {
	return (
		<div className='flex items-center justify-between gap-3 text-sm'>
			<span className='text-muted-foreground'>{label}</span>
			<span className='text-right font-medium'>{value}</span>
		</div>
	);
}

function AutomationSidebarSection({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className='grid gap-4 rounded-xl border bg-background/60 p-4'>
			<h2 className='text-sm font-medium'>{title}</h2>
			<div className='grid'>{children}</div>
		</section>
	);
}

export type GithubMenuState = 'loading' | 'unconfigured' | 'needs-connect' | 'ready';

function useGithubIntegration({
	github,
	value,
	onAutoSaveChange,
}: {
	github: NonNullable<IntegrationConfig['github']>;
	value: AutomationFormValue;
	onAutoSaveChange: (value: AutomationFormValue) => void;
}) {
	const navigate = useNavigate();
	const githubAvailable = useQuery(trpc.github.isAvailable.queryOptions());
	const githubStatus = useQuery({
		...trpc.github.getStatus.queryOptions(),
		enabled: githubAvailable.data === true,
	});
	const connectedGithubLogin = githubStatus.data?.connected === true ? githubStatus.data.user.login : undefined;
	const state = resolveGithubMenuState(githubAvailable.data, githubStatus.data);
	const description = getGithubIntegrationDescription({
		state,
		connectedLogin: connectedGithubLogin,
		connectHref: getGithubConnectHref(),
	});

	function handleEnabledChange(enabled: boolean) {
		if (enabled && state !== 'ready') {
			return;
		}
		const nextGithub = enabled ? { ...github, enabled: true } : { ...github, enabled: false, actions: {} };
		onAutoSaveChange({
			...value,
			integrations: { ...value.integrations, github: nextGithub },
		});
	}

	function handleAddItem(key: GithubMenuItemKey) {
		if (state === 'needs-connect') {
			navigate({ to: '/settings/account' });
			return;
		}
		if (state !== 'ready') {
			return;
		}
		const nextActions = key === 'read' ? (github.actions ?? {}) : { ...(github.actions ?? {}), [key]: true };
		onAutoSaveChange({
			...value,
			integrations: {
				...value.integrations,
				github: { ...github, enabled: true, actions: nextActions },
			},
		});
	}

	function handleRemoveAction(key: GithubActionKey) {
		const nextActions = { ...(github.actions ?? {}), [key]: false };
		onAutoSaveChange({
			...value,
			integrations: {
				...value.integrations,
				github: { ...github, actions: nextActions },
			},
		});
	}

	const activeItems = getActiveGithubItems(github);

	return {
		state,
		description,
		activeItems,
		onAddItem: handleAddItem,
		onRemoveAction: handleRemoveAction,
		onEnabledChange: handleEnabledChange,
	};
}

function getActiveGithubItems(github: NonNullable<IntegrationConfig['github']>): GithubMenuItemKey[] {
	if (!github.enabled) {
		return [];
	}
	const actions = github.actions ?? {};
	const active: GithubMenuItemKey[] = ['read'];
	if (actions.createIssue) {
		active.push('createIssue');
	}
	if (actions.createPullRequest) {
		active.push('createPullRequest');
	}
	if (actions.addComment) {
		active.push('addComment');
	}
	return active;
}

function resolveGithubMenuState(
	available: boolean | undefined,
	status: { connected: boolean } | undefined,
): GithubMenuState {
	if (available === undefined) {
		return 'loading';
	}
	if (!available) {
		return 'unconfigured';
	}
	if (status === undefined) {
		return 'loading';
	}
	return status.connected ? 'ready' : 'needs-connect';
}

function getGithubIntegrationDescription({
	state,
	connectedLogin,
	connectHref,
}: {
	state: GithubMenuState;
	connectedLogin?: string;
	connectHref: string;
}): ReactNode {
	if (state === 'ready' && connectedLogin) {
		return (
			<>
				The agent can read issues, PRs, and files as{' '}
				<span className='font-medium text-foreground'>@{connectedLogin}</span>. Pick the write actions below to
				let it act on the repos too.
			</>
		);
	}

	if (state === 'unconfigured') {
		return 'GitHub integration is not configured for this workspace.';
	}

	if (state === 'loading') {
		return 'Checking GitHub connection...';
	}

	return (
		<>
			Let the agent read issues, PRs, and files, and act on them with the write actions you pick.{' '}
			<a href={connectHref} className='font-medium text-primary underline underline-offset-2'>
				Connect
			</a>{' '}
			GitHub to enable it.
		</>
	);
}

function getGithubConnectHref(): string {
	return `/api/github/connect?returnTo=${encodeURIComponent('/settings/account')}`;
}

function buildWebhookUrl(automationId: string | undefined): string | null {
	if (!automationId || typeof window === 'undefined') {
		return null;
	}
	return `${window.location.origin}/api/automations/${automationId}/run`;
}

function formatDateTime(value: Date | string | null | undefined): string {
	if (!value) {
		return '-';
	}
	return new Date(value).toLocaleString();
}

function mergeValue(value: Partial<AutomationFormValue> | undefined): AutomationFormValue {
	return {
		...defaultValue,
		...value,
		integrations: {
			...defaultValue.integrations,
			...value?.integrations,
		},
	};
}

function getScheduleOption(cron: string): ScheduleOption {
	return schedulePresets.find((preset) => preset.cron === cron)?.value ?? 'custom';
}

function inferScheduleOption(value: AutomationFormValue): ScheduleOption {
	if (!value.cron) {
		return 'weekly';
	}
	return value.scheduleDescription === CUSTOM_SCHEDULE_DESCRIPTION ? 'custom' : getScheduleOption(value.cron);
}

function getSchedulePreset(value: Exclude<ScheduleOption, 'custom'>): SchedulePreset {
	return schedulePresets.find((preset) => preset.value === value) ?? schedulePresets[0];
}

function hasAnyTrigger(value: AutomationFormValue): boolean {
	return Boolean(value.cron.trim()) || value.webhookEnabled || getEnabledNaoEvents(value.eventTriggers).length > 0;
}

function areAutomationValuesEqual(left: AutomationFormValue, right: AutomationFormValue): boolean {
	return serializeAutomationValue(left) === serializeAutomationValue(right);
}

function serializeAutomationValue(value: AutomationFormValue): string {
	return JSON.stringify(normalizeAutomationValue(value));
}

function deserializeAutomationValue(value: string): AutomationFormValue {
	return JSON.parse(value) as AutomationFormValue;
}

function normalizeAutomationValue(value: AutomationFormValue): AutomationFormValue {
	return {
		...value,
		cron: value.cron.trim(),
		scheduleDescription: value.scheduleDescription ?? '',
		mcpServers: value.mcpServers ? [...value.mcpServers].sort() : undefined,
		eventTriggers: normalizeEventTriggers(value.eventTriggers),
		integrations: {
			email: value.integrations.email
				? {
						enabled: value.integrations.email.enabled,
						recipients: value.integrations.email.recipients,
						subject: value.integrations.email.subject ?? '',
					}
				: undefined,
			slack: value.integrations.slack
				? {
						enabled: value.integrations.slack.enabled,
						channelId: value.integrations.slack.channelId,
					}
				: undefined,
			github: value.integrations.github
				? {
						enabled: value.integrations.github.enabled,
						repositories: value.integrations.github.repositories,
						actions: normalizeGithubActions(value.integrations.github.actions),
					}
				: undefined,
		},
	};
}

function normalizeEventTriggers({
	feedback,
	test_run,
	recommendation_run,
}: AutomationEventTriggers): AutomationEventTriggers {
	return {
		feedback: feedback && {
			enabled: feedback.enabled,
			votes: [...feedback.votes].sort(),
			sources: [...feedback.sources].sort(),
		},
		test_run: test_run && { enabled: test_run.enabled, outcomes: [...test_run.outcomes].sort() },
		recommendation_run: recommendation_run && {
			enabled: recommendation_run.enabled,
			outcomes: [...recommendation_run.outcomes].sort(),
		},
	};
}

function normalizeGithubActions(actions: GithubActionsConfig | undefined): GithubActionsConfig {
	return {
		createIssue: Boolean(actions?.createIssue),
		createPullRequest: Boolean(actions?.createPullRequest),
		addComment: Boolean(actions?.addComment),
	};
}

function splitCommaList(value: string): string[] {
	return value
		.split(',')
		.map((item) => item.trim())
		.filter(Boolean);
}

function getEmailRecipientsError(email: IntegrationConfig['email']): string | null {
	if (!email?.enabled) {
		return null;
	}
	const invalidRecipients = email.recipients.filter((recipient) => !isValidEmailAddress(recipient));
	if (invalidRecipients.length === 0) {
		return null;
	}
	return `Enter valid email recipients: ${invalidRecipients.join(', ')}.`;
}

function getSlackIntegrationError(slack: IntegrationConfig['slack']): string | null {
	if (!slack?.enabled) {
		return null;
	}
	return getSlackChannelsSaveError(parseSlackChannels(slack.channelId));
}

function isValidEmailAddress(value: string): boolean {
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function getSubmitErrorMessage(error: unknown): string {
	if (!(error instanceof Error) || !error.message) {
		return 'Failed to save automation.';
	}
	return parseValidationErrorMessage(error.message) ?? error.message;
}

function parseValidationErrorMessage(message: string): string | null {
	try {
		const parsed: unknown = JSON.parse(message);
		if (!Array.isArray(parsed)) {
			return null;
		}
		const messages = parsed
			.map((item) => (isValidationIssue(item) ? item.message : null))
			.filter((item): item is string => Boolean(item));
		return messages.length > 0 ? [...new Set(messages)].join(' ') : null;
	} catch {
		return null;
	}
}

function isValidationIssue(value: unknown): value is { message: string } {
	return typeof value === 'object' && value !== null && 'message' in value && typeof value.message === 'string';
}
