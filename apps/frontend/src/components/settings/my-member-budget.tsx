/* @license Enterprise */

import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useQuery } from '@tanstack/react-query';
import { MEMBER_BUDGET_SOURCE_LABELS } from '@nao/shared/member-budget';

import { MemberBudgetUsage } from '@/components/settings/member-budget-usage';
import { SettingsCard } from '@/components/ui/settings-card';
import { trpc } from '@/main';

export function MyMemberBudget() {
	const { t } = useLocale();
	const budget = useQuery(trpc.memberBudget.getMine.queryOptions());

	return (
		<SettingsCard
			title={t("Your budget")}
			description={t("The spending cap your admins set for you across all providers this period.")}
		>
			{budget.isLoading ? (
				<p className='text-sm text-muted-foreground'><LocalizedText text={"Loading your budget…"} /></p>
			) : budget.isError || !budget.data ? (
				<p className='text-sm text-destructive'><LocalizedText text={"Failed to load your budget."} /></p>
			) : (
				<div className='flex flex-col gap-6'>
					<MemberBudgetUsage
						spendUsd={budget.data.spendUsd}
						limitUsd={budget.data.limitUsd}
						period={budget.data.period}
						nextPeriodStart={budget.data.nextPeriodStart}
						sourceLabel={MEMBER_BUDGET_SOURCE_LABELS[budget.data.source]}
					/>
					{budget.data.groupSharedBudgets.map((groupBudget) => (
						<MemberBudgetUsage
							key={groupBudget.groupId}
							spendUsd={groupBudget.spendUsd}
							limitUsd={groupBudget.limitUsd}
							period={groupBudget.period}
							nextPeriodStart={groupBudget.resetsAt}
							sourceLabel={`Shared budget of ${groupBudget.groupName}`}
						/>
					))}
				</div>
			)}
		</SettingsCard>
	);
}
