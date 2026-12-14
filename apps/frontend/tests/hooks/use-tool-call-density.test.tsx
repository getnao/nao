// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '../helpers/query-client';
import type { ToolCallDensity } from '@nao/shared/types';
import type { ReactNode } from 'react';

import { ChatViewProvider } from '@/contexts/chat-view';
import { useToolCallDensity } from '@/hooks/use-tool-call-density';

vi.mock('@/lib/auth-client', () => ({ useSession: () => ({ data: { user: { id: 'user-1' } } }) }));
vi.mock('@/hooks/use-effective-user-group-features', () => ({
	useEffectiveUserGroupFeatures: () => ({
		toolCallDensityPolicy: { defaultDensity: 'detailed', canChange: true },
		isLoading: false,
	}),
}));
vi.mock('@/main', () => ({
	trpc: {
		user: {
			getPreferences: {
				queryKey: () => ['preferences'],
				queryOptions: () => ({
					queryKey: ['preferences'],
					queryFn: async () => ({ toolCallDensity: 'focused' }),
				}),
			},
			updatePreferences: { mutationOptions: (options: object) => ({ mutationFn: async () => {}, ...options }) },
		},
	},
}));

describe('useToolCallDensity', () => {
	it.each<[string, ToolCallDensity | undefined, ToolCallDensity]>([
		["the viewer's own choice in a regular chat", undefined, 'focused'],
		['the density a replay forces, whatever the viewer picked', 'compact', 'compact'],
	])('returns %s', async (_label, viewDensity, expected) => {
		const queryClient = createTestQueryClient();
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={queryClient}>
				<ChatViewProvider expandOnError toolCallDensity={viewDensity}>
					{children}
				</ChatViewProvider>
			</QueryClientProvider>
		);

		const { result } = renderHook(() => useToolCallDensity(), { wrapper });

		await waitFor(() => expect(result.current[2].isLoading).toBe(false));
		expect(result.current[0]).toBe(expected);
	});
});
