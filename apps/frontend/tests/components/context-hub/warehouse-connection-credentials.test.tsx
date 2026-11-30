// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deferred } from '../../helpers/deferred';
import { createTestQueryClient } from '../../helpers/query-client';
import type { WarehouseConfigSummary } from '@/components/context-hub/warehouse-connection-credentials';
import { WarehouseConnectionCredentials } from '@/components/context-hub/warehouse-connection-credentials';

const mocks = vi.hoisted(() => ({
	updateCredentials: vi.fn(),
	invalidateExplorerQueries: vi.fn(),
}));

vi.mock('@/main', () => ({
	trpc: {
		project: {
			getWarehouseConfigSummaries: {
				queryKey: () => ['warehouse-config-summaries'],
			},
			updateWarehouseConnectionCredentials: {
				mutationOptions: () => ({ mutationFn: mocks.updateCredentials }),
			},
		},
	},
}));
vi.mock('@/lib/context-explorer-queries', () => ({
	invalidateExplorerQueries: mocks.invalidateExplorerQueries,
}));

const SUMMARY: WarehouseConfigSummary = {
	name: 'analytics',
	provider: 'postgres',
	database: 'operations',
	configHash: 'a'.repeat(64),
	fields: [
		{ name: 'password', label: 'Password', configured: true, source: 'literal' as const },
		{ name: 'user', label: 'User', configured: true, source: 'env' as const },
		{ name: 'schema_name', label: 'Default Schema', configured: false, source: null },
	],
};

beforeEach(() => {
	mocks.updateCredentials.mockReset().mockResolvedValue(undefined);
	mocks.invalidateExplorerQueries.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

describe('WarehouseConnectionCredentials', () => {
	it('sends only entered replacements and updates the saved field state', async () => {
		const queryClient = createTestQueryClient();
		const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
		const onDirtyChange = vi.fn();
		render(
			<QueryClientProvider client={queryClient}>
				<WarehouseConnectionCredentials summary={SUMMARY} onDirtyChange={onDirtyChange} />
			</QueryClientProvider>,
		);

		const password = await screen.findByLabelText('Password');
		const user = screen.getByLabelText('User');
		const schema = screen.getByLabelText('Default Schema');
		expect((password as HTMLInputElement).placeholder).toBe('••••••••');
		expect((schema as HTMLInputElement).placeholder).toBe('Not configured');
		fireEvent.change(password, { target: { value: 'new-secret' } });
		fireEvent.change(schema, { target: { value: 'private' } });
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
		expect((user as HTMLInputElement).value).toBe('');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: { password: 'new-secret', schema_name: 'private' },
			}),
		);
		await screen.findByText('Warehouse credentials saved.');

		expect((password as HTMLInputElement).value).toBe('');
		expect((password as HTMLInputElement).placeholder).toBe('••••••••');
		expect((user as HTMLInputElement).placeholder).toBe('••••••••');
		expect((schema as HTMLInputElement).value).toBe('');
		expect((schema as HTMLInputElement).placeholder).toBe('••••••••');
		expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['warehouse-config-summaries'] });
		expect(mocks.invalidateExplorerQueries).toHaveBeenCalledWith(queryClient);
		expect(onDirtyChange).toHaveBeenLastCalledWith(false);
	});

	it('disables credential fields until a pending save completes', async () => {
		const save = deferred<void>();
		mocks.updateCredentials.mockReturnValue(save.promise);
		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={SUMMARY} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		const password = await screen.findByLabelText('Password');
		const user = screen.getByLabelText('User');
		const schema = screen.getByLabelText('Default Schema');
		fireEvent.change(password, { target: { value: 'new-secret' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => expect(password.hasAttribute('disabled')).toBe(true));
		expect(user.hasAttribute('disabled')).toBe(true);
		expect(schema.hasAttribute('disabled')).toBe(true);

		save.resolve();
		await waitFor(() => expect(password.hasAttribute('disabled')).toBe(false));
		expect(user.hasAttribute('disabled')).toBe(false);
		expect(schema.hasAttribute('disabled')).toBe(false);
	});

	it('hides unconfigured Snowflake authentication methods while showing optional fields', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'snowflake',
			database: 'ANALYTICS',
			configHash: 'a'.repeat(64),
			fields: [
				{ name: 'warehouse', label: 'Warehouse', configured: false, source: null },
				{ name: 'password', label: 'Password', configured: true, source: 'env' },
				{ name: 'private_key', label: 'Private Key', configured: false, source: null },
				{ name: 'passphrase', label: 'Private Key Passphrase', configured: false, source: null },
				{ name: 'token', label: 'Programmatic Access Token', configured: false, source: null },
			],
		};

		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		expect(await screen.findByLabelText('Password')).toBeDefined();
		expect(screen.getByLabelText('Warehouse')).toBeDefined();
		expect(screen.queryByLabelText('Private Key')).toBeNull();
		expect(screen.queryByLabelText('Private Key Passphrase')).toBeNull();
		expect(screen.queryByLabelText('Programmatic Access Token')).toBeNull();
	});

	it('preserves newlines in Snowflake private key replacements', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'snowflake',
			database: 'ANALYTICS',
			configHash: 'a'.repeat(64),
			fields: [{ name: 'private_key', label: 'Private Key', configured: true, source: 'env' }],
		};
		const privateKey = '-----BEGIN PRIVATE KEY-----\nkey material\n-----END PRIVATE KEY-----';

		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		const input = await screen.findByLabelText('Private Key');
		expect(input.tagName).toBe('TEXTAREA');
		fireEvent.change(input, { target: { value: privateKey } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: { private_key: privateKey },
			}),
		);
	});
});
