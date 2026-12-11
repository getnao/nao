// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubScrollIntoView } from '../../helpers/browser-stubs';
import { createTestQueryClient } from '../../helpers/query-client';
import type {
	WarehouseConnectionDraft,
	WarehouseConnectionSyncRun,
} from '@/components/context-hub/add-warehouse-connection';
import { AddWarehouseConnection } from '@/components/context-hub/add-warehouse-connection';

const mocks = vi.hoisted(() => ({
	createWarehouseConnection: vi.fn(),
	startProjectSync: vi.fn(),
}));

vi.mock('@/main', () => ({
	trpc: {
		project: {
			createWarehouseConnection: {
				mutationOptions: () => ({ mutationFn: mocks.createWarehouseConnection }),
			},
			getWarehouseConfigSummaries: {
				queryKey: () => ['warehouse-config-summaries'],
			},
		},
		projectSync: {
			start: {
				mutationOptions: () => ({ mutationFn: mocks.startProjectSync }),
			},
			getStatus: {
				queryKey: () => ['project-sync-status'],
			},
		},
	},
}));

beforeAll(() => stubScrollIntoView());
beforeEach(() => {
	mocks.createWarehouseConnection.mockReset().mockResolvedValue({
		connectionName: 'postgres-2',
		syncRun: { id: 'sync-id', status: 'queued' },
	});
	mocks.startProjectSync.mockReset().mockResolvedValue({ id: 'retry-sync-id', status: 'queued' });
});
afterEach(cleanup);

describe('AddWarehouseConnection', () => {
	it('shows credentials for the selected provider', () => {
		renderDraft();

		expect(screen.getByRole('combobox', { name: 'Provider' })).toBeTruthy();
		expect(screen.queryByLabelText('Host')).toBeNull();

		selectPostgres();

		expect(screen.getByText('Dirty draft')).toBeTruthy();
		expect(screen.getByLabelText('Host')).toBeTruthy();
		expect(screen.getByLabelText('Port')).toBeTruthy();
		expect(screen.getByLabelText('Database Name')).toBeTruthy();

		fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'warehouse.example.com' } });
		fireEvent.click(screen.getByRole('button', { name: 'Hide draft' }));
		fireEvent.click(screen.getByRole('button', { name: 'Show draft' }));

		expect((screen.getByLabelText('Host') as HTMLInputElement).value).toBe('warehouse.example.com');
	});

	it('creates the connection and warns that it will sync the project', async () => {
		renderDraft();
		selectPostgres();
		completePostgresForm();

		expect(screen.getByText('Dirty draft')).toBeTruthy();
		expect(screen.getByText('Connecting this warehouse will automatically sync your project.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

		await waitFor(() =>
			expect(mocks.createWarehouseConnection.mock.calls[0]?.[0]).toEqual({
				provider: 'postgres',
				credentials: expect.objectContaining({ host: 'warehouse.example.com', port: 5432 }),
				configHash: 'a'.repeat(64),
			}),
		);
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull());
		expect(screen.getByText('Clean draft')).toBeTruthy();
		expect(screen.getByText('The connection is saved and will be ready after this sync succeeds.')).toBeTruthy();
		expect((screen.getByRole('button', { name: 'Syncing…' }) as HTMLButtonElement).disabled).toBe(true);
		const host = screen.getByLabelText('Host') as HTMLInputElement;
		expect((host.closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
		expect(host.value).toBe('warehouse.example.com');
	});

	it('shows the connection error and keeps the draft open for invalid credentials', async () => {
		mocks.createWarehouseConnection.mockRejectedValue(new Error('Could not connect. Check Host and Password.'));
		renderDraft();
		selectPostgres();
		completePostgresForm();

		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

		expect((await screen.findByRole('alert')).textContent).toContain('Could not connect. Check Host and Password.');
		expect(screen.getByText('Dirty draft')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
	});

	it('shows sync progress and logs after the connection is saved', () => {
		renderDraft(
			{ status: 'syncing', provider: 'postgres', connectionName: 'postgres-2', syncRunId: 'sync-id' },
			{
				id: 'sync-id',
				status: 'running',
				logs: 'Syncing postgres-2',
				error: null,
			},
		);

		const logToggle = screen.getByText('View nao sync logs');
		const details = logToggle.closest('details') as HTMLDetailsElement;
		expect(details.open).toBe(false);
		expect(screen.queryByText('Syncing project')).toBeNull();
		expect(screen.getByRole('button', { name: 'Syncing…' })).toBeTruthy();
		fireEvent.click(logToggle);
		expect(details.open).toBe(true);
		expect(screen.getByText('Syncing postgres-2')).toBeTruthy();
	});

	it('retries when the connection was saved but its sync did not start', async () => {
		renderDraft({ status: 'syncing', provider: 'postgres', connectionName: 'postgres-2', syncRunId: null });

		fireEvent.click(screen.getByRole('button', { name: 'Retry sync' }));

		await waitFor(() => expect(mocks.startProjectSync).toHaveBeenCalledOnce());
		expect(screen.getByRole('button', { name: 'Syncing…' })).toBeTruthy();
	});
});

function renderDraft(
	initialDraft: WarehouseConnectionDraft = { status: 'editing', provider: null },
	syncRun: WarehouseConnectionSyncRun | null = null,
) {
	render(
		<QueryClientProvider client={createTestQueryClient()}>
			<DraftHarness initialDraft={initialDraft} syncRun={syncRun} />
		</QueryClientProvider>,
	);
}

function selectPostgres() {
	fireEvent.keyDown(screen.getByRole('combobox', { name: 'Provider' }), { key: 'Enter' });
	fireEvent.click(screen.getByRole('option', { name: 'Postgres' }));
}

function completePostgresForm() {
	fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'warehouse.example.com' } });
	fireEvent.change(screen.getByLabelText('Database Name'), { target: { value: 'analytics' } });
	fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'nao' } });
	fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } });
}

function DraftHarness({
	initialDraft,
	syncRun,
}: {
	initialDraft: WarehouseConnectionDraft;
	syncRun: WarehouseConnectionSyncRun | null;
}) {
	const [draft, setDraft] = useState<WarehouseConnectionDraft | null>(initialDraft);
	const [shown, setShown] = useState(true);
	const [isDirty, setIsDirty] = useState(false);

	return (
		<>
			<span>{isDirty ? 'Dirty draft' : 'Clean draft'}</span>
			<button type='button' onClick={() => setShown((current) => !current)}>
				{shown ? 'Hide draft' : 'Show draft'}
			</button>
			{shown && draft && (
				<AddWarehouseConnection
					configHash={'a'.repeat(64)}
					draft={draft}
					syncRun={syncRun}
					syncError={null}
					onDraftChange={setDraft}
					onDirtyChange={setIsDirty}
				/>
			)}
		</>
	);
}
