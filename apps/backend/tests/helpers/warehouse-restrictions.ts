import { vi } from 'vitest';

import type { WarehouseRestrictions } from '../../src/services/user-group-context-access.service';

type AccessModule = typeof import('../../src/services/user-group-context-access.service');

/**
 * Module stand-in for `src/services/user-group-context-access.service`. `isRestricted` names the users that row-level
 * security policies restrict: they keep every table and column.
 */
export async function warehouseRestrictionsMock(
	isRestricted: (projectId: string, userId: string) => Promise<boolean>,
): Promise<Pick<AccessModule, 'getWarehouseRestrictions' | 'readsOwnerCopy' | 'resolveMemberRowSecurity'>> {
	const actual = await vi.importActual<AccessModule>('../../src/services/user-group-context-access.service');
	return {
		readsOwnerCopy: actual.readsOwnerCopy,
		resolveMemberRowSecurity: vi.fn(async () => ({ enforced: false as const })),
		getWarehouseRestrictions: async (projectId: string, userId: string): Promise<WarehouseRestrictions> => ({
			tablesOrColumns: false,
			rows: await isRestricted(projectId, userId),
		}),
	};
}
