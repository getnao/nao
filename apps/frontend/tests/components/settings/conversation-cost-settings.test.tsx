// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '../../helpers/query-client';
import { ConversationCostSettings } from '@/components/settings/conversation-cost-settings';

const SAVED_WARNING_USD = 5;

const mocks = vi.hoisted(() => ({
	updateAgentSettings: vi.fn(),
}));

vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ isAdmin: true }) }));

vi.mock('@/main', () => ({
	trpc: {
		project: {
			getAgentSettings: {
				queryOptions: () => ({
					queryKey: ['agent-settings'],
					queryFn: async () => ({ conversationCost: { warningUsd: SAVED_WARNING_USD } }),
				}),
			},
			updateAgentSettings: {
				mutationOptions: (options: object) => ({ mutationFn: mocks.updateAgentSettings, ...options }),
			},
		},
	},
}));

beforeEach(() => {
	mocks.updateAgentSettings.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

describe('ConversationCostSettings', () => {
	it.each([
		['12.5', 12.5],
		['', null],
	])('saves %j as a warning of %s', async (typed, warningUsd) => {
		const input = await renderSettings();

		submit(input, typed);

		await waitFor(() =>
			expect(mocks.updateAgentSettings).toHaveBeenCalledWith(
				{ conversationCost: { warningUsd } },
				expect.anything(),
			),
		);
	});

	it.each(['0', '-5'])('restores the saved warning instead of turning it off for %j', async (typed) => {
		const input = await renderSettings();

		submit(input, typed);

		expect(input.value).toBe(String(SAVED_WARNING_USD));
		expect(mocks.updateAgentSettings).not.toHaveBeenCalled();
	});

	it('restores the saved warning instead of turning it off when the browser reports bad numeric input', async () => {
		const input = await renderSettings();
		Object.defineProperty(input, 'validity', {
			configurable: true,
			value: { badInput: true },
		});

		submit(input, '');

		expect(input.value).toBe(String(SAVED_WARNING_USD));
		expect(mocks.updateAgentSettings).not.toHaveBeenCalled();
	});

	it('restores the saved warning and shows the error when saving fails', async () => {
		mocks.updateAgentSettings.mockRejectedValue(new Error('network error'));
		const input = await renderSettings();

		submit(input, '12');

		await waitFor(() => expect(input.value).toBe(String(SAVED_WARNING_USD)));
		expect(screen.getByText('network error')).toBeTruthy();
		expect(mocks.updateAgentSettings).toHaveBeenCalledTimes(1);
	});
});

async function renderSettings(): Promise<HTMLInputElement> {
	render(
		<QueryClientProvider client={createTestQueryClient()}>
			<ConversationCostSettings />
		</QueryClientProvider>,
	);
	const input = screen.getByRole<HTMLInputElement>('spinbutton');
	await waitFor(() => expect(input.value).toBe(String(SAVED_WARNING_USD)));
	return input;
}

function submit(input: HTMLInputElement, value: string) {
	fireEvent.change(input, { target: { value } });
	fireEvent.blur(input);
}
