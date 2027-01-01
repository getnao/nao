import { useSyncExternalStore } from 'react';
import { ValueStore } from './value-store';
import type { ContextGraphViewState, ContextGraphViewChange } from '@nao/shared/context-editor';

import { getActiveProjectId, useActiveProjectId } from '@/lib/active-project';
import { lensShowing } from '@/lib/context-graph';

const INITIAL_VIEW: ContextGraphViewState = {
	lens: 'tables',
	colorMode: 'usage',
	signal: 'all',
	selectedId: null,
	highlightedIds: [],
	caption: null,
};

/**
 * How the context graph is set up, shared by the graph page, the chat telling its agent about it and that agent. It
 * belongs to one project: another active project starts from the initial view.
 */
const contextGraphViewStore = new ValueStore<{ projectId: string | null; view: ContextGraphViewState }>({
	projectId: null,
	view: INITIAL_VIEW,
});

export function useContextGraphView(): ContextGraphViewState {
	useActiveProjectId();
	return useSyncExternalStore(contextGraphViewStore.subscribe, currentView);
}

export function updateContextGraphView(update: Partial<ContextGraphViewState>): void {
	setView({ ...currentView(), ...update });
}

function currentView(): ContextGraphViewState {
	const { projectId, view } = contextGraphViewStore.getSnapshot();
	return projectId === getActiveProjectId() ? view : INITIAL_VIEW;
}

function setView(view: ContextGraphViewState): void {
	contextGraphViewStore.set({ projectId: getActiveProjectId(), view });
}

/** Applies what the agent asked for, switching the lens when the current one hides the nodes it points at. */
export function applyContextGraphViewChange(change: ContextGraphViewChange): void {
	const current = currentView();
	const pointedIds = [...change.highlightedIds, ...(change.selectedId ? [change.selectedId] : [])];
	setView({
		lens: change.lens ?? lensShowing(pointedIds, current.lens),
		colorMode: change.colorMode ?? current.colorMode,
		signal: change.signal ?? current.signal,
		selectedId: change.selectedId,
		highlightedIds: change.highlightedIds,
		caption: change.caption,
	});
}
