import { useQuery } from '@tanstack/react-query';
import { useAgentContext } from '@/contexts/agent.provider';
import { trpc } from '@/main';

export interface TightestBudget {
	label: string;
	spendUsd: number;
	limitUsd: number;
	resetLabel: string;
}

/** The budget the user is closest to exhausting for the selected provider, refreshed after each answer. */
export function useTightestBudget(): TightestBudget | null {
	const { selectedModel, isRunning } = useAgentContext();
	const project = useQuery(trpc.project.getCurrent.queryOptions());
	const provider = selectedModel?.provider;
	const isBudgeted = project.data != null && !!provider && provider !== 'nao';

	const budgetStatus = useQuery(
		trpc.budget.checkBudgetStatus.queryOptions(
			{ provider: provider ?? 'openai' },
			{ enabled: isBudgeted && !isRunning, staleTime: 0, refetchOnWindowFocus: false },
		),
	);

	return isBudgeted ? (budgetStatus.data?.tightest ?? null) : null;
}
