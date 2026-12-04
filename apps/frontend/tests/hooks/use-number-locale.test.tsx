// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '../helpers/query-client';
import type { ReactNode } from 'react';
import { NumberLocaleContext, useNumberLocale, useNumberLocaleState } from '@/hooks/use-number-locale';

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

function renderLocaleState(providedLocale?: string) {
	const queryClient = createTestQueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>
			<NumberLocaleContext.Provider value={providedLocale}>{children}</NumberLocaleContext.Provider>
		</QueryClientProvider>
	);
	return renderHook(() => useNumberLocaleState(), { wrapper });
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

	it('prefers the locale a page provides and does not read the viewer project', () => {
		mocks.getDisplaySettings.mockResolvedValue({ numberFormat: { locale: 'de-DE' } });

		const { result } = renderLocaleState('fr-FR');

		expect(result.current).toEqual({ numberLocale: 'fr-FR', isReady: true });
		expect(mocks.getDisplaySettings).not.toHaveBeenCalled();
	});

	it('is not ready until the settings answered, then reports the project locale', async () => {
		mocks.getDisplaySettings.mockResolvedValue({ numberFormat: { locale: 'fr-FR' } });

		const { result } = renderLocaleState();

		expect(result.current).toEqual({ numberLocale: 'en-US', isReady: false });
		await waitFor(() => expect(result.current).toEqual({ numberLocale: 'fr-FR', isReady: true }));
	});

	it('is ready with the fallback locale when the settings cannot be read', async () => {
		mocks.getDisplaySettings.mockRejectedValue(new Error('UNAUTHORIZED'));

		const { result } = renderLocaleState();

		await waitFor(() => expect(result.current).toEqual({ numberLocale: 'en-US', isReady: true }));
	});
});
