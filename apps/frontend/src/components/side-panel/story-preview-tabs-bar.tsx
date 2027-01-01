import { useState } from 'react';
import { StoryTabsBar } from './story-tabs-bar';
import type { StoryTab } from '@nao/shared/story-tabs';

import { ActionErrorBanner } from '@/components/action-error-banner';
import { useStoryTabEdit } from '@/contexts/story-tab-edit';

const ADD_TAB_ERROR = 'The new tab could not be saved. Reload the story and try again.';

interface StoryPreviewTabsBarProps {
	tabs: StoryTab[] | null;
	activeIndex: number;
	onSelect: (index: number) => void;
	contentClassName?: string;
}

/** The tab bar of a story being read. People who can edit it can also add tabs, even before it has any. */
export function StoryPreviewTabsBar({ tabs, activeIndex, onSelect, contentClassName }: StoryPreviewTabsBarProps) {
	const tabEdit = useStoryTabEdit();
	const [saveError, setSaveError] = useState<string | null>(null);
	const tabCount = tabs?.length ?? 0;
	if (!tabCount && !tabEdit) {
		return null;
	}

	const addTab = () => {
		setSaveError(null);
		onSelect(Math.max(tabCount, 1));
		tabEdit?.addTab().catch(() => {
			onSelect(activeIndex);
			setSaveError(ADD_TAB_ERROR);
		});
	};

	return (
		<>
			<StoryTabsBar
				tabs={tabs?.map((tab) => ({ title: tab.title })) ?? []}
				activeIndex={activeIndex}
				onSelect={onSelect}
				onAdd={tabEdit ? addTab : undefined}
				contentClassName={contentClassName}
			/>
			{saveError && <ActionErrorBanner message={saveError} />}
		</>
	);
}

export function EmptyStoryTabHint() {
	if (!useStoryTabEdit()) {
		return null;
	}

	return (
		<div className='flex min-h-40 items-center justify-center rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground'>
			Ask the agent to fill this tab or move blocks here
		</div>
	);
}
