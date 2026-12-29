// @vitest-environment jsdom

import {
	addStoryTab,
	deleteStoryTab,
	moveStoryTab,
	renameStoryTab,
	replaceStoryTabInner,
} from '@nao/shared/story-tabs';
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { StoryViewMode } from '@/components/side-panel/story-viewer.types';
import { selectStoryEditorCode, useStoryEditBuffer } from '@/hooks/use-story-edit-buffer';
import { useStoryEditTransitions } from '@/hooks/use-story-edit-transitions';
import { getStoryNavigationBlockerOptions } from '@/hooks/use-story-exit-guard';

const tabbedStory = [
	'<tab title="Overview">',
	'# Overview',
	'</tab>',
	'',
	'<tab title="Details">',
	'Details',
	'</tab>',
].join('\n');

describe('Story editing', () => {
	it('marks changes in any tab metadata as dirty', () => {
		const { result } = renderHook(() => useStoryEditBuffer(tabbedStory));

		act(() => result.current.handleCodeChange(renameStoryTab(tabbedStory, 1, 'Revenue')));

		expect(result.current.isDirty).toBe(true);
	});

	it('keeps newer edits dirty when an earlier save finishes', () => {
		const { result } = renderHook(() => useStoryEditBuffer('# Story'));

		act(() => {
			result.current.handleCodeChange('# First edit');
			result.current.handleCodeChange('# Newer edit');
			result.current.markSaved('# First edit');
		});

		expect(result.current.getCode()).toBe('# Newer edit');
		expect(result.current.isDirty).toBe(true);
	});

	it('keeps rendering the buffer while a clean save is still finishing', () => {
		expect(
			selectStoryEditorCode({
				persistedCode: '# Old persisted Story',
				bufferCode: '# Saved Story',
				isDirty: false,
				isSaving: true,
			}),
		).toBe('# Saved Story');
		expect(
			selectStoryEditorCode({
				persistedCode: '# Refreshed persisted Story',
				bufferCode: '# Stale buffer Story',
				isDirty: false,
				isSaving: false,
			}),
		).toBe('# Refreshed persisted Story');
	});

	it.each<[string, string, StoryViewMode, StoryViewMode, string]>([
		['Edit', 'Code', 'edit', 'code', '# Unsaved visual edit'],
		['valid Code', 'Edit', 'code', 'edit', '# Unsaved code edit'],
		['Edit', 'Preview', 'edit', 'preview', '# Unsaved visual edit'],
		['valid Code', 'Preview', 'code', 'preview', '# Unsaved code edit'],
	])('switches dirty %s to %s without losing the buffer', (_from, _to, initialMode, targetMode, editedCode) => {
		const { result } = renderEditingSession({ initialMode });

		act(() => result.current.changeCode(editedCode));
		act(() => result.current.requestViewMode(targetMode));

		expect(result.current.viewMode).toBe(targetMode);
		expect(result.current.code).toBe(editedCode);
		expect(result.current.isDirty).toBe(true);
	});

	it.each<StoryViewMode>(['edit', 'preview'])(
		'keeps invalid Code active with its buffer intact when leaving for %s',
		(targetMode) => {
			const { result } = renderEditingSession({ initialMode: 'code', isCodeValid: false });

			act(() => result.current.changeCode('<invalid>'));
			act(() => result.current.requestViewMode(targetMode));

			expect(result.current.viewMode).toBe('code');
			expect(result.current.code).toBe('<invalid>');
			expect(result.current.isDirty).toBe(true);
		},
	);

	it('keeps complete tabbed Story operations across Edit and Code', async () => {
		const contentEditedStory = replaceStoryTabInner(tabbedStory, 0, '# Updated overview');
		const addedStory = addStoryTab(contentEditedStory);
		const renamedStory = renameStoryTab(addedStory, 2, 'Forecast');
		const reorderedStory = moveStoryTab(renamedStory, 2, 0);
		const changedStory = deleteStoryTab(reorderedStory, 2);
		const { result } = renderEditingSession({ initialMode: 'edit', initialCode: tabbedStory });

		act(() => result.current.changeCode(changedStory));
		await act(() => result.current.requestViewMode('code'));
		await act(() => result.current.requestViewMode('edit'));

		expect(result.current.code).toBe(changedStory);
		expect(result.current.isDirty).toBe(true);
	});

	it.each([
		['leaves unchanged invalid code', false, 'preview'],
		['stays on edited invalid code', true, 'code'],
	])('%s in the code view', async (_label, isEdited, expectedMode) => {
		const { result } = renderEditingSession({ initialMode: 'code', isCodeValid: false });

		if (isEdited) {
			act(() => result.current.changeCode('# Broken story'));
		}
		await act(() => result.current.requestViewMode('preview'));

		expect(result.current.viewMode).toBe(expectedMode);
	});

	it('only enables route and unload blocking while dirty', () => {
		expect(getStoryNavigationBlockerOptions(false)).toMatchObject({
			disabled: true,
			enableBeforeUnload: false,
		});
		expect(getStoryNavigationBlockerOptions(true)).toMatchObject({
			disabled: false,
			enableBeforeUnload: true,
		});
	});
});

function renderEditingSession({
	initialMode,
	initialCode = '# Story',
	isCodeValid = true,
}: {
	initialMode: StoryViewMode;
	initialCode?: string;
	isCodeValid?: boolean;
}) {
	const requestExit = vi.fn();
	return renderHook(() => {
		const [viewMode, setViewMode] = useState<StoryViewMode>(initialMode);
		const buffer = useStoryEditBuffer(initialCode);
		const transitions = useStoryEditTransitions({
			viewMode,
			setViewMode,
			isDirty: buffer.isDirty,
			isCodeValid,
			isSaving: false,
			requestExit,
		});

		return {
			viewMode,
			code: buffer.getCode(),
			isDirty: buffer.isDirty,
			changeCode: buffer.handleCodeChange,
			requestViewMode: transitions.requestViewMode,
		};
	});
}
