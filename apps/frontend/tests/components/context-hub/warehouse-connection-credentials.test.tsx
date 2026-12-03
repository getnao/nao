// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubLocalStorage, stubScrollIntoView } from '../../helpers/browser-stubs';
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
	stubScrollIntoView();
	setActiveProjectId('project-a');
	mocks.updateCredentials.mockReset().mockResolvedValue(undefined);
	mocks.invalidateExplorerQueries.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

function pasteText(element: Element, value: string): void {
	fireEvent.paste(element, { clipboardData: { getData: () => value } });
}

describe('WarehouseConnectionCredentials', () => {
	it('clears credential drafts when the active project changes', async () => {
		const onDirtyChange = vi.fn();
		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={SUMMARY} onDirtyChange={onDirtyChange} />
			</QueryClientProvider>,
		);

		const projectAPassword = await screen.findByLabelText('Password');
		fireEvent.focus(projectAPassword);
		pasteText(projectAPassword, 'project-a-secret');
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

		act(() => setActiveProjectId('project-b'));

		const password = screen.getByLabelText('Password');
		expect((password as HTMLInputElement).value).toBe('••••••••');
		expect((password as HTMLInputElement).readOnly).toBe(false);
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

		const password = await screen.findByLabelText('Password');
		fireEvent.focus(password);
		pasteText(password, 'stale-secret');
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
		expect(password.getAttribute('placeholder')).toBeNull();
		expect((password as HTMLInputElement).type).toBe('password');
		expect((password as HTMLInputElement).readOnly).toBe(false);
		expect(password.parentElement?.querySelector('button')).toBeNull();
		fireEvent.focus(password);
		password = screen.getByLabelText('Password');
		expect((password as HTMLInputElement).value).toBe('••••••••');
		expect((password as HTMLInputElement).readOnly).toBe(false);
		expect((password as HTMLInputElement).selectionStart).toBe(0);
		expect((password as HTMLInputElement).selectionEnd).toBe(8);
		expect(screen.queryByRole('button', { name: 'Replace Password' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Cancel replacing Password' })).toBeNull();
		fireEvent.keyDown(password, { key: 'Backspace' });
		password = screen.getByLabelText('Password');
		expect((password as HTMLInputElement).value).toBe('');
		fireEvent.blur(password);
		password = screen.getByLabelText('Password');
		expect((password as HTMLInputElement).value).toBe('••••••••');
		fireEvent.focus(password);
		password = screen.getByLabelText('Password');
		expect((user as HTMLInputElement).value).toBe('analytics-user');
		expect((user as HTMLInputElement).type).toBe('text');
		expect((schema as HTMLInputElement).placeholder).toBe('All accessible schemas');
		expect((schema as HTMLInputElement).readOnly).toBe(true);
		expect(schema.getAttribute('title')).toBe('This setting affects synced tables and isn’t editable here.');
		pasteText(password, 'new•secret');
		password = screen.getByLabelText('Password');
		const revealPassword = screen.getByRole('button', { name: 'Show password' });
		fireEvent.click(revealPassword);
		expect((password as HTMLInputElement).type).toBe('text');
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: { password: 'new•secret' },
			}),
		);
		await screen.findByRole('button', { name: 'Saved!' });
		expect(screen.getByRole('status').textContent).toBe('Warehouse credentials saved.');
		view.rerender(
			<QueryClientProvider client={queryClient}>
				<WarehouseConnectionCredentials
					summary={{ ...SUMMARY, configHash: 'b'.repeat(64) }}
					onDirtyChange={onDirtyChange}
				/>
			</QueryClientProvider>,
		);
		expect(screen.getByRole('button', { name: 'Saved!' })).toBeDefined();

		password = screen.getByLabelText('Password');
		expect((password as HTMLInputElement).value).toBe('••••••••');
		expect((password as HTMLInputElement).type).toBe('password');
		expect((password as HTMLInputElement).readOnly).toBe(false);
		expect(screen.queryByRole('button', { name: /show password|hide password/i })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Replace Password' })).toBeNull();
		expect((user as HTMLInputElement).value).toBe('analytics-user');
		expect((schema as HTMLInputElement).value).toBe('');
		expect((schema as HTMLInputElement).placeholder).toBe('All accessible schemas');
		expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['warehouse-config-summaries'] });
		expect(mocks.invalidateExplorerQueries).toHaveBeenCalledWith(queryClient);
		expect(onDirtyChange).toHaveBeenLastCalledWith(false);
	});

	it('marks configured optional credential fields for removal and allows undo', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'bigquery',
			database: 'analytics-project',
			configHash: 'a'.repeat(64),
			fields: [{ name: 'location', label: 'Location', configured: true, source: 'literal', value: 'EU' }],
		};
		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		const location = await screen.findByLabelText('Location');
		fireEvent.change(location, { target: { value: '' } });
		expect(screen.getByText('Removed on save')).toBeDefined();
		expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false);

		fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
		expect((location as HTMLInputElement).value).toBe('EU');
		expect(screen.queryByText('Removed on save')).toBeNull();
		expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);

		fireEvent.change(location, { target: { value: '' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: {},
				removeFields: ['location'],
			}),
		);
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
		fireEvent.focus(password);
		password = screen.getByLabelText('Password');
		pasteText(password, 'new-secret');
		password = screen.getByLabelText('Password');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => expect(password.hasAttribute('disabled')).toBe(true));
		expect(user.hasAttribute('disabled')).toBe(true);
		expect(schema.hasAttribute('disabled')).toBe(true);

		save.resolve();
		await screen.findByRole('button', { name: 'Saved!' });
		password = screen.getByLabelText('Password');
		expect(password.hasAttribute('disabled')).toBe(false);
		expect(user.hasAttribute('disabled')).toBe(false);
		expect(schema.hasAttribute('disabled')).toBe(false);
		expect((schema as HTMLInputElement).readOnly).toBe(true);
	});

	it('shows save errors beside the save button', async () => {
		mocks.updateCredentials.mockRejectedValueOnce(new Error('nao cannot reach the warehouse'));
		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={SUMMARY} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		const password = await screen.findByLabelText('Password');
		fireEvent.focus(password);
		pasteText(password, 'wrong-secret');
		const saveButton = screen.getByRole('button', { name: 'Save' });
		fireEvent.click(saveButton);

		const error = await screen.findByRole('alert');
		expect(error.textContent).toBe('nao cannot reach the warehouse');
		expect(error.parentElement).toBe(saveButton.parentElement);
	});

	it('hides unconfigured Snowflake authentication methods while showing optional fields', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'snowflake',
			database: 'ANALYTICS',
			configHash: 'a'.repeat(64),
			authenticationMethod: 'password',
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
		expect(screen.getByRole('combobox', { name: 'Authentication' }).textContent).toContain('Password');
		expect(screen.getByLabelText('Warehouse')).toBeDefined();
		expect(screen.queryByLabelText('Private Key')).toBeNull();
		expect(screen.queryByLabelText('Private Key Passphrase')).toBeNull();
		expect(screen.queryByLabelText('Programmatic Access Token')).toBeNull();
	});

	it('requires and submits credentials when switching Snowflake authentication methods', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'snowflake',
			database: 'ANALYTICS',
			configHash: 'a'.repeat(64),
			authenticationMethod: 'password',
			fields: [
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

		fireEvent.click(await screen.findByRole('combobox', { name: 'Authentication' }));
		fireEvent.click(await screen.findByRole('option', { name: 'Key pair' }));

		const privateKey = screen.getByLabelText('Private Key');
		expect(privateKey.hasAttribute('aria-invalid')).toBe(false);
		expect(screen.queryByText('Required')).toBeNull();
		expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(privateKey.getAttribute('aria-invalid')).toBe('true');
		expect(screen.getByText('Required')).toBeDefined();
		expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
		expect(mocks.updateCredentials).not.toHaveBeenCalled();

		fireEvent.change(privateKey, { target: { value: 'private-key' } });
		fireEvent.change(screen.getByLabelText('Private Key Passphrase'), {
			target: { value: 'key-passphrase' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: {
					private_key: 'private-key',
					passphrase: 'key-passphrase',
				},
				authenticationMethod: 'private_key',
			}),
		);
	});

	it('shows SSH tunnel errors only after Save and submits a complete new tunnel', async () => {
		const summary: WarehouseConfigSummary = {
			...SUMMARY,
			sshTunnel: {
				configured: false,
				sshHost: null,
				sshPort: null,
				sshUsername: null,
				sshHostKey: null,
				privateKeyConfigured: false,
				passphraseConfigured: false,
			},
		};
		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		const toggle = await screen.findByRole('switch', { name: 'Use SSH tunnel' });
		expect(toggle.getAttribute('aria-checked')).toBe('false');
		fireEvent.click(toggle);

		expect(screen.queryByText('Required')).toBeNull();
		expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(screen.getAllByText('Required')).toHaveLength(5);
		expect(mocks.updateCredentials).not.toHaveBeenCalled();

		fireEvent.change(screen.getByLabelText('Bastion Host'), { target: { value: 'bastion.example.com' } });
		fireEvent.change(screen.getByLabelText('Bastion Port'), { target: { value: '22' } });
		fireEvent.change(screen.getByLabelText('SSH Username'), { target: { value: 'tunnel-user' } });
		fireEvent.change(screen.getByLabelText('SSH Private Key'), { target: { value: 'private-key' } });
		fireEvent.change(screen.getByLabelText('Bastion Host Key'), {
			target: { value: 'bastion.example.com ssh-ed25519 public-key' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: {},
				sshTunnel: {
					action: 'update',
					values: {
						sshHost: 'bastion.example.com',
						sshPort: 22,
						sshUsername: 'tunnel-user',
						sshPrivateKey: 'private-key',
						sshHostKey: 'bastion.example.com ssh-ed25519 public-key',
					},
				},
			}),
		);
	});

	it('prefills and patches an existing SSH tunnel without exposing its secrets', async () => {
		const summary: WarehouseConfigSummary = {
			...SUMMARY,
			sshTunnel: {
				configured: true,
				sshHost: 'old-bastion.example.com',
				sshPort: 22,
				sshUsername: 'tunnel-user',
				sshHostKey: 'old-bastion.example.com ssh-ed25519 public-key',
				privateKeyConfigured: true,
				passphraseConfigured: true,
			},
		};
		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		expect(((await screen.findByLabelText('Bastion Host')) as HTMLInputElement).value).toBe(
			'old-bastion.example.com',
		);
		expect((screen.getByLabelText('Bastion Port') as HTMLInputElement).value).toBe('22');
		expect((screen.getByLabelText('SSH Private Key') as HTMLTextAreaElement).value).toBe('••••••••');
		expect((screen.getByLabelText('Private Key Passphrase') as HTMLInputElement).value).toBe('••••••••');

		const passphrase = screen.getByLabelText('Private Key Passphrase');
		fireEvent.focus(passphrase);
		fireEvent.keyDown(passphrase, { key: 'Backspace' });
		fireEvent.blur(screen.getByLabelText('Private Key Passphrase'));
		expect((screen.getByLabelText('Private Key Passphrase') as HTMLInputElement).value).toBe('');
		expect(screen.getByText('Removed on save')).toBeDefined();

		fireEvent.change(screen.getByLabelText('Bastion Host'), { target: { value: 'new-bastion.example.com' } });
		pasteText(screen.getByLabelText('SSH Private Key'), 'new-private-key');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: {},
				sshTunnel: {
					action: 'update',
					values: {
						sshHost: 'new-bastion.example.com',
						sshPrivateKey: 'new-private-key',
					},
					removeFields: ['sshPrivateKeyPassphrase'],
				},
			}),
		);
	});

	it('submits removal when an existing SSH tunnel is disabled', async () => {
		const summary: WarehouseConfigSummary = {
			...SUMMARY,
			sshTunnel: {
				configured: true,
				sshHost: 'bastion.example.com',
				sshPort: 22,
				sshUsername: 'tunnel-user',
				sshHostKey: 'bastion.example.com ssh-ed25519 public-key',
				privateKeyConfigured: true,
				passphraseConfigured: false,
			},
		};
		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		fireEvent.click(await screen.findByRole('switch', { name: 'Use SSH tunnel' }));
		expect(screen.queryByLabelText('Bastion Host')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: {},
				sshTunnel: { action: 'remove' },
			}),
		);
	});

	it('distinguishes read-only BigQuery data scope while keeping it selectable', async () => {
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
				{
					name: 'dataset_id',
					label: 'Dataset ID',
					configured: false,
					source: null,
					value: null,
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

		const projectId = (await screen.findByLabelText('GCP Project ID')) as HTMLInputElement;
		const datasetId = screen.getByLabelText('Dataset ID') as HTMLInputElement;
		expect(projectId.readOnly).toBe(true);
		expect(projectId.disabled).toBe(false);
		expect(projectId.classList.contains('cursor-not-allowed')).toBe(true);
		expect(projectId.getAttribute('title')).toBe('This setting affects synced tables and isn’t editable here.');
		projectId.select();
		expect(projectId.selectionStart).toBe(0);
		expect(projectId.selectionEnd).toBe(projectId.value.length);
		expect(datasetId.readOnly).toBe(true);
		expect(datasetId.classList.contains('bg-muted/50')).toBe(true);
		expect(datasetId.placeholder).toBe('All accessible datasets');
		expect(screen.getAllByText('This setting affects synced tables and isn’t editable here.')).toHaveLength(2);
		expect(screen.queryByLabelText('Sso')).toBeNull();
		expect(screen.queryByLabelText('Partition filters')).toBeNull();
	});

	it('shows that an unconfigured StarRocks catalog includes every accessible catalog', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'starrocks',
			database: null,
			configHash: 'a'.repeat(64),
			fields: [{ name: 'catalog', label: 'Catalog', configured: false, source: null, value: null }],
		};

		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		const catalog = (await screen.findByLabelText('Catalog')) as HTMLInputElement;
		expect(catalog.readOnly).toBe(true);
		expect(catalog.placeholder).toBe('All accessible catalogs');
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

	it('sends the current Snowflake authentication method when adding its passphrase', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'snowflake',
			database: 'ANALYTICS',
			configHash: 'a'.repeat(64),
			authenticationMethod: 'private_key',
			fields: [
				{ name: 'private_key', label: 'Private Key', configured: true, source: 'env', value: null },
				{ name: 'passphrase', label: 'Private Key Passphrase', configured: false, source: null, value: null },
			],
		};

		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		fireEvent.change(await screen.findByLabelText('Private Key Passphrase'), {
			target: { value: 'new-passphrase' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: { passphrase: 'new-passphrase' },
				authenticationMethod: 'private_key',
			}),
		);

		let input = screen.getByLabelText('Private Key Passphrase') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('••••••••'));

		fireEvent.focus(input);
		fireEvent.keyDown(input, { key: 'Backspace' });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[1]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: {},
				authenticationMethod: 'private_key',
				removeFields: ['passphrase'],
			}),
		);

		input = screen.getByLabelText('Private Key Passphrase') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe(''));
	});

	it('preserves newlines in Snowflake private key replacements', async () => {
		const summary: WarehouseConfigSummary = {
			name: 'analytics',
			provider: 'snowflake',
			database: 'ANALYTICS',
			configHash: 'a'.repeat(64),
			authenticationMethod: 'private_key',
			fields: [{ name: 'private_key', label: 'Private Key', configured: true, source: 'env', value: null }],
		};
		const privateKey = '-----BEGIN PRIVATE KEY-----\nkey material\n-----END PRIVATE KEY-----';

		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<WarehouseConnectionCredentials summary={summary} onDirtyChange={vi.fn()} />
			</QueryClientProvider>,
		);

		let input = await screen.findByLabelText('Private Key');
		expect(input.tagName).toBe('TEXTAREA');
		expect((input as HTMLTextAreaElement).value).toBe('••••••••');
		fireEvent.focus(input);
		input = screen.getByLabelText('Private Key');
		pasteText(input, privateKey);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.updateCredentials.mock.calls[0]?.[0]).toEqual({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: { private_key: privateKey },
				authenticationMethod: 'private_key',
			}),
		);
	});
});
