// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '../../helpers/query-client';
import { LinkingCodesCard } from '@/components/settings/linking-code-section';

const PHONE = '33600000000';

const mocks = vi.hoisted(() => ({
	regenerateCode: vi.fn(),
	listWhatsappLinks: vi.fn(),
	unlinkWhatsapp: vi.fn(),
}));

vi.mock('@/lib/auth-client', () => ({
	useSession: () => ({ data: { user: { id: 'user-1', email: 'user@example.com' } } }),
}));

vi.mock('@/main', () => {
	const query = (key: string, queryFn: () => unknown = () => ({ projectConfig: {} })) => ({
		queryOptions: () => ({ queryKey: [key], queryFn }),
	});
	return {
		trpc: {
			project: {
				getWhatsappConfig: query('whatsapp'),
				getTelegramConfig: query('telegram'),
				getMattermostConfig: query('mattermost'),
				getDiscordConfig: query('discord'),
				getCurrentUserWhatsappLinks: query('whatsapp-links', () => mocks.listWhatsappLinks()),
				regenerateCurrentUserMessagingProviderCode: {
					mutationOptions: () => ({ mutationFn: () => mocks.regenerateCode() }),
				},
				unlinkCurrentUserWhatsappLink: {
					mutationOptions: () => ({ mutationFn: mocks.unlinkWhatsapp }),
				},
			},
		},
	};
});

describe('LinkingCodesCard', () => {
	beforeEach(() => {
		mocks.regenerateCode.mockReset().mockResolvedValueOnce('code-one').mockResolvedValueOnce('code-two');
		mocks.listWhatsappLinks.mockReset().mockResolvedValue([{ whatsappUserId: PHONE }]);
		mocks.unlinkWhatsapp.mockReset().mockResolvedValue({ success: true });
	});

	afterEach(cleanup);

	it('shows a code created for this visit', async () => {
		renderCard();

		expect(await screen.findByText('code-one')).toBeTruthy();
		expect(mocks.regenerateCode).toHaveBeenCalledOnce();
	});

	it.each(['Refresh code', 'Unlink'])('replaces the code after "%s"', async (buttonName) => {
		renderCard();
		await screen.findByText('code-one');

		fireEvent.click(await screen.findByRole('button', { name: buttonName }));

		expect(await screen.findByText('code-two')).toBeTruthy();
		await waitFor(() => expect(screen.queryByText('code-one')).toBeNull());
	});
});

function renderCard() {
	render(
		<QueryClientProvider client={createTestQueryClient()}>
			<LinkingCodesCard provider='whatsapp' />
		</QueryClientProvider>,
	);
}
