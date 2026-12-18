// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '../../helpers/query-client';
import { OrgSsoSettings } from '@/components/settings/org-sso-settings';

const mocks = vi.hoisted(() => ({ getSso: vi.fn(), configureSso: vi.fn() }));

vi.mock('@/main', () => ({
	trpc: {
		organization: {
			getSso: {
				queryKey: () => ['organization', 'getSso'],
				queryOptions: () => ({ queryKey: ['organization', 'getSso'], queryFn: mocks.getSso }),
			},
			configureSso: {
				mutationOptions: (options: object) => ({ mutationFn: mocks.configureSso, ...options }),
			},
		},
	},
}));

const TENANT_ID = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const ENTRA_ISSUER = `https://login.microsoftonline.com/${TENANT_ID}/v2.0`;
const NOT_CONNECTED = {
	providerId: 'sso-acme',
	domains: ['acme.com'],
	issuer: null,
	clientId: null,
	hasClientSecret: false,
	additionalScopes: [],
	redirectUri: 'https://nao.example.com/api/auth/sso/callback/sso-acme',
	ssoLicensed: true,
	updatedAt: new Date('2026-12-15T00:00:00Z'),
};

describe('OrgSsoSettings', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getSso.mockResolvedValue(NOT_CONNECTED);
		mocks.configureSso.mockResolvedValue(NOT_CONNECTED);
	});

	afterEach(cleanup);

	it('connects Microsoft Entra ID from its tenant ID', async () => {
		await renderSettings();
		fireEvent.click(screen.getByRole('button', { name: 'Microsoft Entra ID' }));

		type('Directory (tenant) ID', ` ${TENANT_ID.toUpperCase()} `);
		type('Application (client) ID', 'entra-client');
		type('Client secret', 'entra-secret');
		type('Additional scopes', 'offline_access api://snowflake/session:role-any');
		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

		await waitFor(() => expect(mocks.configureSso).toHaveBeenCalled());
		expect(mocks.configureSso.mock.calls[0][0]).toEqual({
			issuer: ENTRA_ISSUER,
			clientId: 'entra-client',
			clientSecret: 'entra-secret',
			additionalScopes: ['offline_access', 'api://snowflake/session:role-any'],
		});
	});

	it.each(['common', 'acme.onmicrosoft.com'])('refuses %s as an Entra tenant', async (tenant) => {
		await renderSettings();
		fireEvent.click(screen.getByRole('button', { name: 'Microsoft Entra ID' }));

		type('Directory (tenant) ID', tenant);
		type('Application (client) ID', 'entra-client');
		type('Client secret', 'entra-secret');
		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

		expect(await screen.findByText('Enter the Directory (tenant) ID of your Entra tenant.')).toBeTruthy();
		expect(mocks.configureSso).not.toHaveBeenCalled();
	});

	it('reopens a connected Entra tenant on its tenant ID, and another IdP on its issuer', async () => {
		mocks.getSso.mockResolvedValue({ ...NOT_CONNECTED, issuer: ENTRA_ISSUER, clientId: 'entra-client' });
		await renderSettings();

		expect(field('Directory (tenant) ID').value).toBe(TENANT_ID);
		expect(screen.queryByLabelText('Issuer URL')).toBeNull();

		cleanup();
		mocks.getSso.mockResolvedValue({ ...NOT_CONNECTED, issuer: 'https://acme.okta.com', clientId: 'okta-client' });
		await renderSettings();

		expect(field('Issuer URL').value).toBe('https://acme.okta.com');
		expect(screen.queryByLabelText('Directory (tenant) ID')).toBeNull();
	});
});

async function renderSettings() {
	render(
		<QueryClientProvider client={createTestQueryClient()}>
			<OrgSsoSettings />
		</QueryClientProvider>,
	);
	await screen.findByText('Single sign-on');
}

function field(label: string): HTMLInputElement {
	return screen.getByLabelText(label, { exact: false });
}

function type(label: string, value: string) {
	fireEvent.change(field(label), { target: { value } });
}
