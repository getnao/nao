// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '../helpers/query-client';
import type { BrandingState } from '@/hooks/use-branding';
import { Route } from '@/routes/consent';

const mocks = vi.hoisted(() => ({ branding: {} as BrandingState }));

vi.mock('@tanstack/react-router', async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: Record<string, unknown>) => ({
		options,
		useSearch: () => ({ client_id: 'claude', scope: 'openid' }),
	}),
}));
vi.mock('@/main', () => ({
	trpc: {
		branding: {
			getPublic: { queryOptions: () => ({ queryKey: ['branding'], queryFn: () => mocks.branding }) },
		},
	},
}));
vi.mock('@/lib/auth-client', () => ({ authClient: { oauth2: { consent: vi.fn() } } }));

const branding = (overrides: Partial<BrandingState>): BrandingState => ({
	enabled: true,
	appName: 'Acme AI',
	tabTitle: null,
	brandColor: null,
	hasLogo: true,
	hasFavicon: false,
	updatedAt: 7,
	...overrides,
});

const renderConsent = async (state: BrandingState) => {
	mocks.branding = state;
	const Consent = Route.options.component!;
	const { container } = await act(async () =>
		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<Consent />
			</QueryClientProvider>,
		),
	);
	await screen.findByText(`Claude is requesting access to your ${state.enabled ? state.appName : 'nao'} account.`);
	return container;
};

beforeEach(() => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ client_id: 'claude', client_name: 'Claude' })),
	);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('Consent page', () => {
	it.each([
		['the white-label logo and name', branding({}), '/branding/logo?v=7'],
		['the nao logo and name when white-label is off', branding({ enabled: false }), null],
	])('shows %s', async (_case, state, logoSource) => {
		const container = await renderConsent(state);

		expect(container.querySelector('img')?.getAttribute('src') ?? null).toBe(logoSource);
	});
});
