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

const WAREHOUSE_CONNECTIONS = [
	{ key: 'snowflake-analytics', provider: 'snowflake', database: 'ANALYTICS' },
	{ key: 'postgres-operations', provider: 'postgres', database: 'operations' },
];

function renderNavigator(warehouseConnections = WAREHOUSE_CONNECTIONS, onOpenWarehouseConnection = vi.fn()) {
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
				warehouseConnections={warehouseConnections}
				selectedWarehouseConnectionKey={warehouseConnections[0]?.key ?? null}
				onOpenWarehouseConnection={onOpenWarehouseConnection}
			/>
		</QueryClientProvider>,
	);
}

describe('ContextHubNavigator', () => {
	it('hides warehouse connections when the project has none', () => {
		renderNavigator([]);

		expect(screen.queryByText('Warehouse connection')).toBeNull();
	});

	it('shows, counts, and opens every connected warehouse', () => {
		const onOpenWarehouseConnection = vi.fn();
		renderNavigator(WAREHOUSE_CONNECTIONS, onOpenWarehouseConnection);

		expect(screen.getByText('Warehouse connection').closest('div')?.textContent).toContain('2');
		expect(screen.getByText('operations')).toBeDefined();
		fireEvent.click(screen.getByText('ANALYTICS'));

		expect(onOpenWarehouseConnection).toHaveBeenCalledWith('snowflake-analytics');
	});
});
