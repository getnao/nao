import { useSyncExternalStore } from 'react';
import { ValueStore } from './value-store';
import type { ContextGraphViewState, ContextGraphViewChange } from '@nao/shared/context-editor';

import { lensShowing } from '@/lib/context-graph';

const INITIAL_VIEW: ContextGraphViewState = {
	lens: 'tables',
	colorMode: 'usage',
	signal: 'all',
	selectedId: null,
	highlightedIds: [],
	caption: null,
};

/** How the context graph is set up, shared by the graph page, the chat telling its agent about it and that agent. */
const contextGraphViewStore = new ValueStore<ContextGraphViewState>(INITIAL_VIEW);

export const useContextGraphView = () =>
	useSyncExternalStore(contextGraphViewStore.subscribe, contextGraphViewStore.getSnapshot);

export function updateContextGraphView(update: Partial<ContextGraphViewState>): void {
	contextGraphViewStore.set({ ...contextGraphViewStore.getSnapshot(), ...update });
}

/** Applies what the agent asked for, switching the lens when the current one hides the nodes it points at. */
export function applyContextGraphViewChange(change: ContextGraphViewChange): void {
	const current = contextGraphViewStore.getSnapshot();
	const pointedIds = [...change.highlightedIds, ...(change.selectedId ? [change.selectedId] : [])];
	contextGraphViewStore.set({
		lens: change.lens ?? lensShowing(pointedIds, current.lens),
		colorMode: change.colorMode ?? current.colorMode,
		signal: change.signal ?? current.signal,
		selectedId: change.selectedId,
		highlightedIds: change.highlightedIds,
		caption: change.caption,
	});
}
