// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '../helpers/query-client';
import type { ReactNode } from 'react';
import { useNumberLocale } from '@/hooks/use-number-locale';

const mocks = vi.hoisted(() => ({ getDisplaySettings: vi.fn() }));

vi.mock('@/main', () => ({
	trpc: {
		project: {
			getDisplaySettings: {
				queryOptions: () => ({ queryKey: ['display-settings'], queryFn: mocks.getDisplaySettings }),
			},
		},
	},
}));

function renderLocale() {
	const queryClient = createTestQueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	return renderHook(() => useNumberLocale(), { wrapper });
}

describe('useNumberLocale', () => {
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it('falls back to en-US while the settings load', () => {
		mocks.getDisplaySettings.mockReturnValue(new Promise(() => {}));

		expect(renderLocale().result.current).toBe('en-US');
	});

	it.each([
		{ settings: { numberFormat: { locale: 'fr-FR' } }, expected: 'fr-FR' },
		{ settings: { dateFormat: { preset: 'iso' } }, expected: 'en-US' },
	])('resolves $expected from $settings', async ({ settings, expected }) => {
		mocks.getDisplaySettings.mockResolvedValue(settings);

		const { result } = renderLocale();

		await waitFor(() => expect(mocks.getDisplaySettings).toHaveBeenCalled());
		await waitFor(() => expect(result.current).toBe(expected));
	});
});
