// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '../../helpers/query-client';
import { useCustomStoryFileEdits } from '@/components/custom-story/use-custom-story-file-edits';

const { previewFn, saveFn } = vi.hoisted(() => ({ previewFn: vi.fn(), saveFn: vi.fn() }));

vi.mock('@/hooks/use-debounced-value', () => ({
	useDebouncedValue: (value: unknown) => value,
}));

vi.mock('@/main', () => ({
	trpc: {
		story: {
			previewCustomStoryFiles: {
				mutationOptions: () => ({
					mutationFn: previewFn,
				}),
			},
			saveCustomStoryFiles: {
				mutationOptions: () => ({
					mutationFn: saveFn,
				}),
			},
			listVersions: {
				queryKey: (input: unknown) => ['story.listVersions', input],
			},
			getCustomVersion: {
				queryKey: (input: unknown) => ['story.getCustomVersion', input],
			},
		},
	},
}));

const SOURCE = { kind: 'owner' as const, chatId: 'chat-1', storySlug: 'revenue' };
const ORIGINAL = 'Hello';
const DRAFT = '';
const LATER_DRAFT = 'Hi';
const SUCCESS = {
	success: true as const,
	app: { kind: 'react' as const, bundle: 'draft-bundle' },
	styles: [],
	usesState: false,
	hasLocalState: false,
};

function setup() {
	const queryClient = createTestQueryClient();
	return renderHook(() => useCustomStoryFileEdits(SOURCE, 1), {
		wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
	});
}

describe('useCustomStoryFileEdits', () => {
	beforeEach(() => {
		previewFn.mockReset();
		saveFn.mockReset();
		saveFn.mockResolvedValue({ success: true, version: 2 });
	});

	it('builds a draft preview from unsaved files without waiting for App view', async () => {
		previewFn.mockResolvedValue(SUCCESS);
		const { result } = setup();

		act(() => result.current.setDraft('app.jsx', DRAFT, ORIGINAL));

		await waitFor(() => expect(result.current.preview?.app).toEqual(SUCCESS.app));
		expect(previewFn.mock.calls[0]?.[0]).toEqual({
			chatId: 'chat-1',
			storySlug: 'revenue',
			versionNumber: 1,
			files: [{ path: 'app.jsx', content: DRAFT }],
		});
	});

	it('keeps the last good preview when a later build fails', async () => {
		previewFn.mockResolvedValueOnce(SUCCESS).mockResolvedValueOnce({
			success: false,
			buildErrors: ['app.jsx:1:1 — broken'],
		});
		const { result } = setup();

		act(() => result.current.setDraft('app.jsx', DRAFT, ORIGINAL));
		await waitFor(() => expect(result.current.preview?.app).toEqual(SUCCESS.app));

		act(() => result.current.setDraft('app.jsx', LATER_DRAFT, ORIGINAL));
		await waitFor(() => expect(result.current.buildErrors).toEqual(['app.jsx:1:1 — broken']));

		expect(result.current.preview?.app).toEqual(SUCCESS.app);
	});

	it('surfaces a failed preview request instead of keeping the published app with no error', async () => {
		previewFn.mockRejectedValue(new Error('The story has a newer version. Reload it and edit again.'));
		const { result } = setup();

		act(() => result.current.setDraft('app.jsx', DRAFT, ORIGINAL));

		await waitFor(() =>
			expect(result.current.buildErrors).toEqual(['The story has a newer version. Reload it and edit again.']),
		);
		expect(result.current.preview).toBeNull();
	});

	it('drops the last good preview when the edited files no longer match it', async () => {
		previewFn.mockResolvedValueOnce(SUCCESS).mockResolvedValueOnce({
			success: false,
			buildErrors: ['other.jsx:1:1 — broken'],
		});
		const { result } = setup();

		act(() => result.current.setDraft('app.jsx', DRAFT, ORIGINAL));
		await waitFor(() => expect(result.current.preview?.app).toEqual(SUCCESS.app));

		act(() => {
			result.current.setDraft('app.jsx', ORIGINAL, ORIGINAL);
			result.current.setDraft('other.jsx', 'broken', '');
		});

		await waitFor(() => expect(result.current.buildErrors).toEqual(['other.jsx:1:1 — broken']));
		expect(result.current.preview).toBeNull();
	});

	it('drops save build errors when the draft changes', async () => {
		previewFn.mockResolvedValue(SUCCESS);
		saveFn.mockResolvedValueOnce({ success: false, buildErrors: ['app.jsx:1:1 — save'] });
		const { result } = setup();

		act(() => result.current.setDraft('app.jsx', DRAFT, ORIGINAL));
		await waitFor(() => expect(result.current.preview?.app).toEqual(SUCCESS.app));
		await act(async () => {
			await result.current.save();
		});
		expect(result.current.buildErrors).toEqual(['app.jsx:1:1 — save']);

		act(() => result.current.setDraft('app.jsx', LATER_DRAFT, ORIGINAL));
		expect(result.current.buildErrors).toEqual([]);
	});
});
