import { FlaskConical, Lightbulb, ThumbsUp, Trash2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
	AutomationEventTriggers,
	AutomationRunOutcomeTrigger,
	NaoEventType,
	NaoRunEventType,
	RunOutcome,
} from '@nao/shared/types';
import type { TriggerSelectOption } from '@/components/automation-feedback-trigger-row';
import {
	buildDefaultFeedbackTrigger,
	FeedbackTriggerRow,
	TriggerSelect,
} from '@/components/automation-feedback-trigger-row';
import NaoLogo from '@/components/icons/nao-logo.svg';
import {
	DropdownMenuItem,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import { NAO_EVENT_LABELS } from '@/lib/automation-triggers';

type NaoEventTriggerOption = {
	type: NaoEventType;
	Icon: LucideIcon;
	requiresContextAccess?: boolean;
};

const NAO_EVENT_TRIGGER_OPTIONS: NaoEventTriggerOption[] = [
	{ type: 'feedback', Icon: ThumbsUp },
	{ type: 'test_run', Icon: FlaskConical, requiresContextAccess: true },
	{ type: 'recommendation_run', Icon: Lightbulb, requiresContextAccess: true },
];

const RUN_EVENT_TYPES: NaoRunEventType[] = ['test_run', 'recommendation_run'];

const RUN_EVENT_ROWS: Record<NaoRunEventType, { Icon: LucideIcon; label: string }> = {
	test_run: { Icon: FlaskConical, label: 'On scheduled test run' },
	recommendation_run: { Icon: Lightbulb, label: 'On recommendation run' },
};

const OUTCOME_OPTIONS: TriggerSelectOption<RunOutcome>[] = [
	{ value: 'any', label: 'Any outcome', selection: ['succeeded', 'failed'] },
	{ value: 'succeeded', label: 'Succeeded', selection: ['succeeded'] },
	{ value: 'failed', label: 'Failed', selection: ['failed'] },
];

/** Chat feedback, tests and recommendations are only open to admins and context admins. */
type NaoEventTriggerContext = {
	canUseChatFeedback: boolean;
};

export function NaoEventsSubmenu({
	eventTriggers,
	context,
	onAdd,
}: {
	eventTriggers: AutomationEventTriggers;
	context: NaoEventTriggerContext;
	onAdd: (eventType: NaoEventType) => void;
}) {
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger>
				<NaoEventsIcon />
				<span>nao Events</span>
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent sideOffset={6} alignOffset={-5} className='w-auto min-w-36'>
				{NAO_EVENT_TRIGGER_OPTIONS.map((option) => {
					const isAdded = Boolean(eventTriggers[option.type]?.enabled);
					const isForbidden = option.requiresContextAccess && !context.canUseChatFeedback;
					return (
						<DropdownMenuItem
							key={option.type}
							onSelect={() => onAdd(option.type)}
							disabled={isAdded || isForbidden}
						>
							<option.Icon className='size-4' />
							<span>{NAO_EVENT_LABELS[option.type]}</span>
							{isAdded && <span className='ml-auto text-xs text-muted-foreground'>Added</span>}
						</DropdownMenuItem>
					);
				})}
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}

/** The nao logo is wider than tall, so it is drawn at the optical width of the lucide icons beside it. */
function NaoEventsIcon() {
	return (
		<span className='inline-flex size-4 shrink-0 items-center justify-center'>
			<NaoLogo className='size-[13px]' />
		</span>
	);
}

export function NaoEventTriggerRows({
	eventTriggers,
	context,
	onChange,
	disabled,
}: {
	eventTriggers: AutomationEventTriggers;
	context: NaoEventTriggerContext;
	onChange: (eventTriggers: AutomationEventTriggers) => void;
	disabled: boolean;
}) {
	const { feedback } = eventTriggers;
	const runTriggers = RUN_EVENT_TYPES.flatMap((eventType) => {
		const trigger = eventTriggers[eventType];
		return trigger?.enabled ? [{ eventType, trigger }] : [];
	});
	return (
		<>
			{feedback?.enabled && (
				<FeedbackTriggerRow
					trigger={feedback}
					canUseChatSource={context.canUseChatFeedback}
					onChange={(trigger) => onChange({ ...eventTriggers, feedback: trigger })}
					onRemove={() => onChange(removeNaoEventTrigger(eventTriggers, 'feedback'))}
					disabled={disabled}
				/>
			)}
			{runTriggers.map(({ eventType, trigger }) => (
				<RunOutcomeTriggerRow
					key={eventType}
					eventType={eventType}
					trigger={trigger}
					canUseRunEvents={context.canUseChatFeedback}
					onChange={(updated) => onChange({ ...eventTriggers, [eventType]: updated })}
					onRemove={() => onChange(removeNaoEventTrigger(eventTriggers, eventType))}
					disabled={disabled}
				/>
			))}
		</>
	);
}

export function canAddNaoEventTrigger(
	eventTriggers: AutomationEventTriggers,
	context: NaoEventTriggerContext,
): boolean {
	return NAO_EVENT_TRIGGER_OPTIONS.some(
		(option) =>
			!eventTriggers[option.type]?.enabled && (!option.requiresContextAccess || context.canUseChatFeedback),
	);
}

/** Re-enables a paused event trigger with its previous settings, or adds it with defaults. */
export function addNaoEventTrigger(
	eventTriggers: AutomationEventTriggers,
	eventType: NaoEventType,
	context: NaoEventTriggerContext,
): AutomationEventTriggers {
	const existing = eventTriggers[eventType];
	const trigger = existing ? { ...existing, enabled: true } : buildDefaultEventTrigger(eventType, context);
	return { ...eventTriggers, [eventType]: trigger };
}

function RunOutcomeTriggerRow({
	eventType,
	trigger,
	canUseRunEvents,
	onChange,
	onRemove,
	disabled,
}: {
	eventType: NaoRunEventType;
	trigger: AutomationRunOutcomeTrigger;
	canUseRunEvents: boolean;
	onChange: (trigger: AutomationRunOutcomeTrigger) => void;
	onRemove: () => void;
	disabled: boolean;
}) {
	const { Icon, label } = RUN_EVENT_ROWS[eventType];
	return (
		<div className='grid gap-1.5 rounded-lg px-2 py-1.5'>
			<div className='flex items-center justify-between gap-3'>
				<div className='flex min-w-0 items-center gap-2'>
					<Icon className='size-4 shrink-0 text-muted-foreground' />
					<span className='text-sm font-medium'>{label}</span>
				</div>
				<div className='flex items-center gap-1'>
					<TriggerSelect
						ariaLabel={`${label} outcomes`}
						options={OUTCOME_OPTIONS}
						selection={trigger.outcomes}
						onChange={(outcomes) => onChange({ ...trigger, outcomes })}
						disabled={disabled}
						canUseChatSource
					/>
					<button
						type='button'
						onClick={onRemove}
						disabled={disabled}
						aria-label={`Remove ${label.toLowerCase()} trigger`}
						className='inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50'
					>
						<Trash2 className='size-3.5' />
					</button>
				</div>
			</div>
			{!canUseRunEvents && (
				<p className='text-xs text-muted-foreground'>
					Only admins and context admins can run automations on test and recommendation runs.
				</p>
			)}
		</div>
	);
}

function buildDefaultEventTrigger(eventType: NaoEventType, context: NaoEventTriggerContext) {
	if (eventType === 'feedback') {
		return buildDefaultFeedbackTrigger(context.canUseChatFeedback);
	}
	return { enabled: true, outcomes: ['failed'] } satisfies AutomationRunOutcomeTrigger;
}

function removeNaoEventTrigger(
	eventTriggers: AutomationEventTriggers,
	eventType: NaoEventType,
): AutomationEventTriggers {
	const { [eventType]: _removed, ...remaining } = eventTriggers;
	return remaining;
}
