// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '../../helpers/query-client';
import type { ReactNode } from 'react';
import { NumberFormatSection } from '@/components/settings/number-format-section';

const mocks = vi.hoisted(() => ({ getDisplaySettings: vi.fn(), updateDisplaySettings: vi.fn() }));

vi.mock('@/main', () => ({
	trpc: {
		project: {
			getDisplaySettings: {
				queryOptions: () => ({ queryKey: ['display-settings'], queryFn: mocks.getDisplaySettings }),
			},
			updateDisplaySettings: {
				mutationOptions: (options: object) => ({ mutationFn: mocks.updateDisplaySettings, ...options }),
			},
		},
	},
}));
vi.mock('@/components/ui/select', () => ({
	Select: ({
		value,
		onValueChange,
		disabled,
		children,
	}: {
		value: string;
		onValueChange: (value: string) => void;
		disabled?: boolean;
		children: ReactNode;
	}) => (
		<select
			aria-label='Number format'
			value={value}
			disabled={disabled}
			onChange={(event) => onValueChange(event.target.value)}
		>
			{children}
		</select>
	),
	SelectTrigger: () => null,
	SelectValue: () => null,
	SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
	SelectItem: ({ children, value }: { children: ReactNode; value: string }) => (
		<option value={value}>{children}</option>
	),
}));

const normalizeSpaces = (text: string) => text.replace(/\s/g, ' ');

function renderSection(isAdmin = true) {
	return render(
		<QueryClientProvider client={createTestQueryClient()}>
			<NumberFormatSection isAdmin={isAdmin} />
		</QueryClientProvider>,
	);
}

describe('NumberFormatSection', () => {
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it.each([
		{ settings: {}, preview: '1,234,567.89' },
		{ settings: { numberFormat: { locale: 'fr-FR' } }, preview: '1 234 567,89' },
	])('previews the saved locale as $preview', async ({ settings, preview }) => {
		mocks.getDisplaySettings.mockResolvedValue(settings);

		renderSection();

		await waitFor(() => {
			expect(normalizeSpaces(screen.getByText(preview, { selector: 'span.font-mono' }).textContent ?? '')).toBe(
				preview,
			);
		});
	});

	it('saves the locale picked by an admin', async () => {
		mocks.getDisplaySettings.mockResolvedValue({});
		mocks.updateDisplaySettings.mockResolvedValue({});
		renderSection();

		fireEvent.change(await screen.findByLabelText('Number format'), { target: { value: 'de-DE' } });

		await waitFor(() => {
			expect(mocks.updateDisplaySettings).toHaveBeenCalledWith(
				{ numberFormat: { locale: 'de-DE' } },
				expect.anything(),
			);
		});
	});

	it('keeps a locale from NAO_DEFAULT_NUMBER_LOCALE selectable when it is not a preset', async () => {
		mocks.getDisplaySettings.mockResolvedValue({ numberFormat: { locale: 'sv-SE' } });

		renderSection();

		const select = (await screen.findByLabelText('Number format')) as HTMLSelectElement;
		await waitFor(() => expect(select.value).toBe('sv-SE'));
	});

	it('disables the select for non-admins', async () => {
		mocks.getDisplaySettings.mockResolvedValue({});

		renderSection(false);

		expect(((await screen.findByLabelText('Number format')) as HTMLSelectElement).disabled).toBe(true);
	});
});
