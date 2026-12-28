// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deferred } from '../helpers/deferred';
import { createTestQueryClient } from '../helpers/query-client';
import { StoryRenameDialog } from '@/components/story-rename';

const mocks = vi.hoisted(() => ({ rename: vi.fn(), invalidateStoryTitleCaches: vi.fn() }));

vi.mock('@/main', () => ({
	trpc: {
		story: { rename: { mutationOptions: (options: object) => ({ ...options, mutationFn: mocks.rename }) } },
	},
}));
vi.mock('@/lib/stories-cache', () => ({ invalidateStoryTitleCaches: mocks.invalidateStoryTitleCaches }));

describe('StoryRenameDialog', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.rename.mockResolvedValue(undefined);
	});

	afterEach(cleanup);

	it('saves the trimmed name, refreshes the story lists and closes', async () => {
		const onClose = renderDialog();

		submitName('  Revenue 2026  ');

		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
		expect(mocks.rename.mock.calls[0][0]).toEqual({ storyId: 'story-1', title: 'Revenue 2026' });
		expect(mocks.invalidateStoryTitleCaches).toHaveBeenCalledOnce();
	});

	it('closes without saving an unchanged name', () => {
		const onClose = renderDialog();

		submitName('Revenue ');

		expect(onClose).toHaveBeenCalledOnce();
		expect(mocks.rename).not.toHaveBeenCalled();
	});

	it('refuses an empty name', () => {
		const onClose = renderDialog();

		submitName('   ');

		expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
		expect(onClose).not.toHaveBeenCalled();
		expect(mocks.rename).not.toHaveBeenCalled();
	});

	it('stays open while the rename is running', async () => {
		const save = deferred<void>();
		mocks.rename.mockReturnValue(save.promise);
		const onClose = renderDialog();

		submitName('Revenue 2026');
		await waitFor(() => expect(mocks.rename).toHaveBeenCalledOnce());
		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
		expect(onClose).not.toHaveBeenCalled();

		save.resolve();
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
	});

	it('closes on Escape when nothing is being saved', () => {
		const onClose = renderDialog();

		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

		expect(onClose).toHaveBeenCalledOnce();
	});

	it('stays open with the error when the rename fails', async () => {
		mocks.rename.mockRejectedValue(new Error('Story not found.'));
		const onClose = renderDialog();

		submitName('Revenue 2026');

		expect(await screen.findByText('Story not found.')).toBeDefined();
		expect(onClose).not.toHaveBeenCalled();
	});
});

function renderDialog() {
	const onClose = vi.fn();
	render(
		<QueryClientProvider client={createTestQueryClient()}>
			<StoryRenameDialog storyId='story-1' title='Revenue' onClose={onClose} />
		</QueryClientProvider>,
	);
	return onClose;
}

function submitName(name: string) {
	const input = screen.getByRole('textbox', { name: 'Story name' });
	fireEvent.change(input, { target: { value: name } });
	fireEvent.submit(input);
}
