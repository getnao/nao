import type { UserRole } from '@nao/shared/types';

export function canUseAdminAgent(role: UserRole | null): boolean {
	return role === 'admin' || role === 'context_admin';
}
