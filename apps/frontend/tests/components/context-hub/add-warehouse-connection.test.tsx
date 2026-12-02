// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubScrollIntoView } from '../../helpers/browser-stubs';
import { createTestQueryClient } from '../../helpers/query-client';
import type { WarehouseConnectionDraft } from '@/components/context-hub/add-warehouse-connection';
import { AddWarehouseConnection } from '@/components/context-hub/add-warehouse-connection';

const mocks = vi.hoisted(() => ({
	createWarehouseConnection: vi.fn(),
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
	},
}));

beforeAll(() => stubScrollIntoView());
beforeEach(() => {
	mocks.createWarehouseConnection.mockReset().mockResolvedValue({
		connectionName: 'postgres-2',
		syncRun: { id: 'sync-id', status: 'queued' },
	});
});
afterEach(cleanup);

describe('AddWarehouseConnection', () => {
	it('shows credentials for the selected provider', () => {
		renderDraft();

		expect(screen.getByRole('combobox', { name: 'Provider' })).toBeTruthy();
		expect(screen.queryByLabelText('Host')).toBeNull();

		selectPostgres();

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
	});

	it('shows the connection error and keeps the draft open for invalid credentials', async () => {
		mocks.createWarehouseConnection.mockRejectedValue(new Error('Could not connect. Check Host and Password.'));
		renderDraft();
		selectPostgres();
		completePostgresForm();

		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

		expect((await screen.findByRole('alert')).textContent).toContain('Could not connect. Check Host and Password.');
		expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
	});
});

function renderDraft() {
	render(
		<QueryClientProvider client={createTestQueryClient()}>
			<DraftHarness />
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

function DraftHarness() {
	const [draft, setDraft] = useState<WarehouseConnectionDraft | null>({ provider: null });
	const [shown, setShown] = useState(true);

	return (
		<>
			<button type='button' onClick={() => setShown((current) => !current)}>
				{shown ? 'Hide draft' : 'Show draft'}
			</button>
			{shown && draft && (
				<AddWarehouseConnection configHash={'a'.repeat(64)} draft={draft} onDraftChange={setDraft} />
			)}
		</>
	);
}
