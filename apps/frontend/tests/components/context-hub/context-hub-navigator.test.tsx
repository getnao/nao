// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '../../helpers/query-client';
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

function renderNavigator(onOpenWarehouseCredentials?: () => void) {
	render(
		<QueryClientProvider client={createTestQueryClient()}>
			<ContextHubNavigator
				tableFolders={[]}
				docs={[]}
				tests={undefined}
				search=''
				selectedPath={null}
				onSearchChange={vi.fn()}
				onOpenFile={vi.fn()}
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
