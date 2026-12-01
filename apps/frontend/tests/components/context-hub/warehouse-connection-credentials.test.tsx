// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubLocalStorage } from '../../helpers/browser-stubs';
import { deferred } from '../../helpers/deferred';
import { createTestQueryClient } from '../../helpers/query-client';
import type { WarehouseConfigSummary } from '@/components/context-hub/warehouse-connection-credentials';
import { WarehouseConnectionCredentials } from '@/components/context-hub/warehouse-connection-credentials';
import { setActiveProjectId } from '@/lib/active-project';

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
		{ name: 'password', label: 'Password', configured: true, source: 'literal' as const, value: null },
		{ name: 'user', label: 'User', configured: true, source: 'env' as const, value: 'analytics-user' },
		{ name: 'schema_name', label: 'Default Schema', configured: false, source: null, value: null },
	],
};

beforeEach(() => {
	stubLocalStorage();
	setActiveProjectId('project-a');
	mocks.updateCredentials.mockReset().mockResolvedValue(undefined);
	mocks.invalidateExplorerQueries.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

describe('WarehouseConnectionCredentials', () => {
	it('clears credential drafts when the active project changes', async () => {
		const onDirtyChange = vi.fn();
		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={SUMMARY} onDirtyChange={onDirtyChange} />
			</QueryClientProvider>,
		);

		fireEvent.click(await screen.findByRole('button', { name: 'Replace Password' }));
		fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'project-a-secret' } });
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

		act(() => setActiveProjectId('project-b'));

		const password = screen.getByLabelText('Password');
		expect((password as HTMLInputElement).value).toBe('••••••••');
		expect((password as HTMLInputElement).readOnly).toBe(true);
		expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
		expect(mocks.updateCredentials).not.toHaveBeenCalled();
	});

	it('preserves credential drafts until a configuration reload is confirmed', async () => {
		const queryClient = createTestQueryClient();
		const onDirtyChange = vi.fn();
		const view = render(
			<QueryClientProvider client={queryClient}>
				<WarehouseConnectionCredentials summary={SUMMARY} onDirtyChange={onDirtyChange} />
			</QueryClientProvider>,
		);

		fireEvent.click(await screen.findByRole('button', { name: 'Replace Password' }));
		fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'stale-secret' } });
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

		view.rerender(
			<QueryClientProvider client={queryClient}>
				<WarehouseConnectionCredentials
					summary={{ ...SUMMARY, configHash: 'b'.repeat(64) }}
					onDirtyChange={onDirtyChange}
				/>
			</QueryClientProvider>,
		);

		expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('stale-secret');
		expect(screen.getByRole('alert').textContent).toContain(
			'Warehouse configuration changed while you were editing',
		);
		expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
		expect(onDirtyChange).toHaveBeenLastCalledWith(true);
		fireEvent.click(screen.getByRole('button', { name: 'Discard draft and use latest configuration' }));

		await waitFor(() => expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('••••••••'));
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
		expect(screen.queryByText(/Warehouse configuration changed while you were editing/)).toBeNull();
		expect(mocks.updateCredentials).not.toHaveBeenCalled();
	});

	it('sends only entered replacements and updates the saved field state', async () => {
		const queryClient = createTestQueryClient();
		const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
		const onDirtyChange = vi.fn();
		const view = render(
			<QueryClientProvider client={queryClient}>
				<WarehouseConnectionCredentials summary={SUMMARY} onDirtyChange={onDirtyChange} />
			</QueryClientProvider>,
		);

		let password = await screen.findByLabelText('Password');
		const user = screen.getByLabelText('User');
		const schema = screen.getByLabelText('Default Schema');
		expect((password as HTMLInputElement).value).toBe('••••••••');
		expect((password as HTMLInputElement).type).toBe('password');
		expect((password as HTMLInputElement).readOnly).toBe(true);
		expect(password.parentElement?.querySelector('button')).toBeNull();
		fireEvent.focus(password);
		expect((password as HTMLInputElement).selectionStart).toBe(0);
		expect((password as HTMLInputElement).selectionEnd).toBe(8);
		expect((user as HTMLInputElement).value).toBe('analytics-user');
		expect((user as HTMLInputElement).type).toBe('text');
		expect((schema as HTMLInputElement).placeholder).toBe('Not configured');
		fireEvent.click(screen.getByRole('button', { name: 'Replace Password' }));
		password = screen.getByLabelText('Password');
		expect((password as HTMLInputElement).value).toBe('');
		expect((password as HTMLInputElement).readOnly).toBe(false);
		expect(screen.getByRole('button', { name: 'Cancel replacing Password' })).toBeDefined();
		fireEvent.change(password, { target: { value: 'new•secret' } });
		const revealPassword = screen.getByRole('button', { name: 'Show password' });
		fireEvent.click(revealPassword);
		expect((password as HTMLInputElement).type).toBe('text');
		fireEvent.change(schema, { target: { value: 'private' } });
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: { password: 'new•secret', schema_name: 'private' },
			}),
		);
		await screen.findByText('Warehouse credentials saved.');
		view.rerender(
			<QueryClientProvider client={queryClient}>
				<WarehouseConnectionCredentials
					summary={{ ...SUMMARY, configHash: 'b'.repeat(64) }}
					onDirtyChange={onDirtyChange}
				/>
			</QueryClientProvider>,
		);
		expect(screen.getByText('Warehouse credentials saved.')).toBeDefined();

		password = screen.getByLabelText('Password');
		expect((password as HTMLInputElement).value).toBe('••••••••');
		expect((password as HTMLInputElement).type).toBe('password');
		expect((password as HTMLInputElement).readOnly).toBe(true);
		expect(screen.queryByRole('button', { name: /show password|hide password/i })).toBeNull();
		expect(screen.getByRole('button', { name: 'Replace Password' })).toBeDefined();
		expect((user as HTMLInputElement).value).toBe('analytics-user');
		expect((schema as HTMLInputElement).value).toBe('');
		expect((schema as HTMLInputElement).placeholder).toBe('Not configured');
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

		let password = await screen.findByLabelText('Password');
		const user = screen.getByLabelText('User');
		const schema = screen.getByLabelText('Default Schema');
		fireEvent.click(screen.getByRole('button', { name: 'Replace Password' }));
		password = screen.getByLabelText('Password');
		fireEvent.change(password, { target: { value: 'new-secret' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => expect(password.hasAttribute('disabled')).toBe(true));
		expect(user.hasAttribute('disabled')).toBe(true);
		expect(schema.hasAttribute('disabled')).toBe(true);

		save.resolve();
		await screen.findByText('Warehouse credentials saved.');
		password = screen.getByLabelText('Password');
		expect(password.hasAttribute('disabled')).toBe(false);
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
				{ name: 'warehouse', label: 'Warehouse', configured: false, source: null, value: null },
				{ name: 'password', label: 'Password', configured: true, source: 'env', value: null },
				{ name: 'private_key', label: 'Private Key', configured: false, source: null, value: null },
				{ name: 'passphrase', label: 'Private Key Passphrase', configured: false, source: null, value: null },
				{ name: 'token', label: 'Programmatic Access Token', configured: false, source: null, value: null },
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

	it('hides BigQuery settings that are not credential fields', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'bigquery',
			database: 'analytics-project',
			configHash: 'a'.repeat(64),
			fields: [
				{
					name: 'project_id',
					label: 'GCP Project ID',
					configured: true,
					source: 'literal',
					value: 'analytics-project',
				},
				{ name: 'sso', label: 'Sso', configured: true, source: 'literal', value: null },
				{
					name: 'partition_filters',
					label: 'Partition filters',
					configured: true,
					source: 'literal',
					value: null,
				},
			],
		};

		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		expect(await screen.findByLabelText('GCP Project ID')).toBeDefined();
		expect(screen.queryByLabelText('Sso')).toBeNull();
		expect(screen.queryByLabelText('Partition filters')).toBeNull();
	});

	it('hides configured and unconfigured provider fields marked as hidden', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'redshift',
			database: 'analytics',
			configHash: 'a'.repeat(64),
			fields: [
				{ name: 'host', label: 'Host', configured: true, source: 'literal', value: 'db.example.com' },
				{
					name: 'auth_mode',
					label: 'Authentication',
					configured: true,
					source: 'literal',
					value: 'password',
				},
				{ name: 'sslmode', label: 'SSL Mode', configured: false, source: null, value: null },
			],
		};

		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		expect(await screen.findByLabelText('Host')).toBeDefined();
		expect(screen.queryByLabelText('Authentication')).toBeNull();
		expect(screen.queryByLabelText('SSL Mode')).toBeNull();
	});

	it('preserves newlines in Snowflake private key replacements', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'snowflake',
			database: 'ANALYTICS',
			configHash: 'a'.repeat(64),
			fields: [{ name: 'private_key', label: 'Private Key', configured: true, source: 'env', value: null }],
		};
		const privateKey = '-----BEGIN PRIVATE KEY-----\nkey material\n-----END PRIVATE KEY-----';

		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		const input = await screen.findByLabelText('Private Key');
		expect(input.tagName).toBe('TEXTAREA');
		expect((input as HTMLTextAreaElement).value).toBe('••••••••');
		fireEvent.click(screen.getByRole('button', { name: 'Replace Private Key' }));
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
