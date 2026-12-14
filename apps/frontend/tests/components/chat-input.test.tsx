// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '../helpers/query-client';
import { BudgetBanner } from '@/components/chat-input';

const mocks = vi.hoisted(() => ({
	budgetStatus: { level: 'ok', message: null } as { level: string; message: string | null },
}));

vi.mock('@/main', () => ({
	trpc: {
		project: {
			getCurrent: {
				queryOptions: () => ({ queryKey: ['project'], queryFn: async () => ({ id: 'project-id' }) }),
			},
		},
		budget: {
			checkBudgetStatus: {
				queryOptions: () => ({ queryKey: ['budget-status'], queryFn: async () => mocks.budgetStatus }),
			},
		},
	},
}));

vi.mock('@/contexts/agent.provider', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useAgentContext: () => ({
		error: undefined,
		clearError: vi.fn(),
		selectedModel: { provider: 'anthropic', modelId: 'claude-sonnet-5' },
	}),
}));

const BUDGET_MESSAGE = 'You have used 90% of the Anthropic budget.';
const COST_WARNING = 'This conversation has already cost $3.20.';

beforeEach(() => {
	mocks.budgetStatus = { level: 'ok', message: null };
});

afterEach(() => {
	cleanup();
});

describe('BudgetBanner', () => {
	it('shows the budget warning in place of the conversation cost warning', async () => {
		mocks.budgetStatus = { level: 'warning', message: BUDGET_MESSAGE };

		renderBudgetBanner();

		expect(await screen.findByText(BUDGET_MESSAGE)).toBeTruthy();
		expect(screen.queryByText(COST_WARNING)).toBeNull();
	});

	it('shows the conversation cost warning while no budget limit is near', async () => {
		renderBudgetBanner();

		expect(await screen.findByText(COST_WARNING)).toBeTruthy();
	});
});

function renderBudgetBanner() {
	render(
		<QueryClientProvider client={createTestQueryClient()}>
			<BudgetBanner fallback={<p>{COST_WARNING}</p>} />
		</QueryClientProvider>,
	);
}
