// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '../../helpers/query-client';
import type { ContextHubDoc } from '@/lib/context-hub';
import { ContextHubNavigator } from '@/components/context-hub/context-hub-navigator';

vi.mock('@/main', () => ({
	trpc: {
		skill: {
			listPersonal: {
				queryOptions: () => ({ queryKey: ['personal-skills'], queryFn: async () => [] }),
			},
			listShareRequests: {
				queryOptions: () => ({ queryKey: ['skill-share-requests'], queryFn: async () => [] }),
			},
		},
	},
}));

afterEach(cleanup);

function renderNavigator(
	onOpenWarehouseCredentials?: () => void,
	options: { docs?: ContextHubDoc[]; search?: string; onOpenFile?: (path: string) => void } = {},
) {
	return render(
		<QueryClientProvider client={createTestQueryClient()}>
			<ContextHubNavigator
				tableFolders={[]}
				docs={options.docs ?? []}
				tests={undefined}
				search={options.search ?? ''}
				selectedPath={null}
				onSearchChange={vi.fn()}
				onOpenFile={options.onOpenFile ?? vi.fn()}
				onOpenTests={vi.fn()}
				onOpenTest={vi.fn()}
				onNewSkill={vi.fn()}
				skillPage={null}
				onOpenSkillPage={vi.fn()}
				isGraphOpen={false}
				onOpenWarehouseCredentials={onOpenWarehouseCredentials}
			/>
		</QueryClientProvider>,
	);
}

describe('ContextHubNavigator', () => {
	it('expands a dynamic folder section and opens its file', () => {
		const onOpenFile = vi.fn();
		renderNavigator(undefined, {
			docs: [{ path: '/context/faraz.md', title: 'faraz', section: 'folder:context', folder: 'context' }],
			onOpenFile,
		});

		const section = screen.getByRole('button', { name: 'context' });
		expect(section.getAttribute('aria-expanded')).toBe('false');
		expect(section.querySelector('.lucide-folder')).not.toBeNull();
		fireEvent.click(section);
		expect(section.getAttribute('aria-expanded')).toBe('true');
		fireEvent.click(screen.getByRole('button', { name: /faraz/ }));
		expect(onOpenFile).toHaveBeenCalledWith('/context/faraz.md');
	});

	it('shows matching folder sections expanded during search', () => {
		renderNavigator(undefined, {
			docs: [
				{
					path: '/playbooks/nested/start.md',
					title: 'start',
					section: 'folder:playbooks',
					folder: 'playbooks/nested',
				},
			],
			search: 'start',
		});

		expect(screen.getByRole('button', { name: 'playbooks' }).getAttribute('aria-expanded')).toBe('true');
		expect(screen.getByRole('button', { name: /start/ })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'context' })).toBeNull();
	});

	it('does not show a separate warehouse connection section', () => {
		renderNavigator();

		expect(screen.queryByText('Warehouse connection')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Manage warehouse credentials' })).toBeNull();
	});

	it('opens warehouse credentials from the Tables section action', () => {
		const onOpenWarehouseCredentials = vi.fn();
		renderNavigator(onOpenWarehouseCredentials);

		fireEvent.click(screen.getByRole('button', { name: 'Manage warehouse credentials' }));

		expect(onOpenWarehouseCredentials).toHaveBeenCalledOnce();
	});
});
