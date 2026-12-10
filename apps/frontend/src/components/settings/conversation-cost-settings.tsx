import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CONVERSATION_COST_TIER_FACTORS, MAX_BUDGET_LIMIT_USD } from '@nao/shared/types';
import { Input } from '@/components/ui/input';
import { SettingsCard } from '@/components/ui/settings-card';
import { SettingsControlRow } from '@/components/ui/settings-toggle-row';
import { usePermissions } from '@/hooks/use-permissions';
import { trpc } from '@/main';

const INPUT_ID = 'conversation-cost-warning';

export function ConversationCostSettings() {
	const { isAdmin } = usePermissions();
	const queryClient = useQueryClient();
	const agentSettings = useQuery(trpc.project.getAgentSettings.queryOptions());
	const savedWarningUsd = agentSettings.data?.conversationCost?.warningUsd ?? null;
	const [draft, setDraft] = useState(formatDraft(savedWarningUsd));
	const updateAgentSettings = useMutation(
		trpc.project.updateAgentSettings.mutationOptions({
			onSuccess: () =>
				queryClient.invalidateQueries({ queryKey: trpc.project.getAgentSettings.queryOptions().queryKey }),
			onError: () => setDraft(formatDraft(savedWarningUsd)),
		}),
	);

	useEffect(() => {
		setDraft(formatDraft(savedWarningUsd));
	}, [savedWarningUsd]);

	const saveDraft = (input: HTMLInputElement) => {
		if (input.validity.badInput) {
			const restored = formatDraft(savedWarningUsd);
			input.value = restored;
			setDraft(restored);
			return;
		}
		const warningUsd = parseDraft(draft);
		if (warningUsd === undefined || warningUsd === savedWarningUsd) {
			setDraft(formatDraft(savedWarningUsd));
			return;
		}
		updateAgentSettings.mutate({ conversationCost: { warningUsd } });
	};

	return (
		<SettingsCard
			title='Conversation cost warning'
			description='Warn users in the chat once a conversation reaches this cost, and suggest starting a new one.'
		>
			<SettingsControlRow
				id={INPUT_ID}
				label='Warn from'
				description={`Dollars spent in one conversation. The warning shows again at ${describeRepeatFactors()} this amount. Leave empty to turn it off.`}
				control={
					<div className='flex items-center gap-1 text-sm text-muted-foreground'>
						$
						<Input
							id={INPUT_ID}
							type='number'
							min={0}
							max={MAX_BUDGET_LIMIT_USD}
							step='any'
							placeholder='Off'
							value={draft}
							disabled={!isAdmin || agentSettings.isPending || updateAgentSettings.isPending}
							onChange={(event) => {
								if (!event.currentTarget.validity.badInput) {
									setDraft(event.target.value);
								}
							}}
							onBlur={(event) => saveDraft(event.currentTarget)}
							onKeyDown={(event) => {
								if (event.key === 'Enter') {
									event.currentTarget.blur();
								}
							}}
							className='w-20 h-7 text-right [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none'
						/>
					</div>
				}
			/>
			{updateAgentSettings.error && (
				<p className='text-sm text-destructive'>{updateAgentSettings.error.message}</p>
			)}
		</SettingsCard>
	);
}

function formatDraft(warningUsd: number | null): string {
	return warningUsd === null ? '' : String(warningUsd);
}

/** Null turns the warning off and only comes from an empty field; undefined is an invalid amount to discard. */
function parseDraft(draft: string): number | null | undefined {
	if (draft.trim() === '') {
		return null;
	}
	const value = Number(draft);
	if (!Number.isFinite(value) || value <= 0) {
		return undefined;
	}
	return Math.min(value, MAX_BUDGET_LIMIT_USD);
}

function describeRepeatFactors(): string {
	return CONVERSATION_COST_TIER_FACTORS.slice(1)
		.map((factor) => `${factor}×`)
		.join(' and ');
}
