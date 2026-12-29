// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StoryPreviewTabsBar } from '@/components/side-panel/story-preview-tabs-bar';
import { TooltipProvider } from '@/components/ui/tooltip';

const mocks = vi.hoisted(() => ({ tabEdit: null as { addTab: () => Promise<void> } | null }));

vi.mock('@/contexts/story-tab-edit', () => ({ useStoryTabEdit: () => mocks.tabEdit }));

const TABS = [
	{ title: 'Sales', innerCode: 'Sales' },
	{ title: 'Regions', innerCode: 'Regions' },
];

describe('StoryPreviewTabsBar', () => {
	afterEach(() => {
		cleanup();
		mocks.tabEdit = null;
	});

	it.each([
		['a story without tabs', null, 0],
		['a tabbed story', TABS, 2],
	])('lets only people who can edit add a tab to %s', (_label, tabs, tabCount) => {
		const { rerender } = render(<Bar tabs={tabs} />);
		expect(screen.queryByRole('button', { name: 'Add tab' })).toBeNull();
		expect(screen.queryAllByRole('button')).toHaveLength(tabCount);

		mocks.tabEdit = { addTab: vi.fn().mockResolvedValue(undefined) };
		rerender(<Bar tabs={tabs} />);
		expect(screen.getByRole('button', { name: 'Add tab' })).toBeTruthy();
	});

	it('shows a virtual first tab and selects the new tab while it is saved', () => {
		const onSelect = vi.fn();
		mocks.tabEdit = { addTab: vi.fn().mockResolvedValue(undefined) };
		render(<Bar tabs={null} onSelect={onSelect} />);

		expect(screen.getByText('Overview')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Add tab' }));

		expect(mocks.tabEdit.addTab).toHaveBeenCalledOnce();
		expect(onSelect).toHaveBeenCalledWith(1);
	});

	it('explains a failed save and goes back to the tab that was shown', async () => {
		const onSelect = vi.fn();
		mocks.tabEdit = { addTab: vi.fn().mockRejectedValue(new Error('Conflict')) };
		render(<Bar tabs={TABS} onSelect={onSelect} />);

		fireEvent.click(screen.getByRole('button', { name: 'Add tab' }));

		expect((await screen.findByRole('alert')).textContent).toContain('could not be saved');
		expect(onSelect).toHaveBeenLastCalledWith(0);
	});
});

function Bar({ tabs, onSelect = () => {} }: { tabs: typeof TABS | null; onSelect?: (index: number) => void }) {
	return (
		<TooltipProvider>
			<StoryPreviewTabsBar tabs={tabs} activeIndex={0} onSelect={onSelect} />
		</TooltipProvider>
	);
}
