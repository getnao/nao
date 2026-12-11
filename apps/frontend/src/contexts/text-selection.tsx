import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

import { getTextOffset, isRangeInIgnoredRegion } from '@/lib/selection-dom.utils';
import { useMemoObject } from '@/hooks/useMemoObject';
import { isTypingTarget } from '@/lib/keyboard-shortcuts';

export interface SelectionState {
	text: string;
	start: number;
	end: number;
	range: Range;
}

interface SelectionContainersValue {
	containerRef: React.RefObject<HTMLDivElement | null>;
	pageContainerRef: React.RefObject<HTMLDivElement | null>;
}

interface SelectionContextValue extends SelectionContainersValue {
	selection: SelectionState | null;
	clearSelection: () => void;
}

const SelectionContext = createContext<SelectionContextValue | null>(null);
const SelectionContainersContext = createContext<SelectionContainersValue | null>(null);

export const useSelection = (): SelectionContextValue => {
	const ctx = useContext(SelectionContext);
	if (!ctx) {
		throw new Error('useSelection must be used within SelectionProvider');
	}
	return ctx;
};

export const useOptionalSelection = () => useContext(SelectionContext);

/** Stable container refs that do not re-render consumers when the user highlights or clears text. */
export const useOptionalSelectionContainers = () => useContext(SelectionContainersContext);

export const SelectionProvider = ({ children, resetKey }: { children: React.ReactNode; resetKey?: string }) => {
	const [selection, setSelection] = useState<SelectionState | null>(null);
	const [prevResetKey, setPrevResetKey] = useState(resetKey);
	const containerRef = useRef<HTMLDivElement>(null);
	const pageContainerRef = useContext(SelectionContainersContext)?.pageContainerRef ?? containerRef;

	if (resetKey !== prevResetKey) {
		setPrevResetKey(resetKey);
		setSelection(null);
	}

	useEffect(() => {
		const handleMouseDown = () => setSelection(null);
		document.addEventListener('mousedown', handleMouseDown);
		return () => document.removeEventListener('mousedown', handleMouseDown);
	}, []);

	const handleMouseUp = useCallback(() => {
		const sel = window.getSelection();
		if (!sel || sel.isCollapsed || !containerRef.current) {
			return;
		}

		const range = sel.getRangeAt(0);
		const text = sel.toString().trim();
		if (!text || !containerRef.current.contains(range.commonAncestorContainer)) {
			return;
		}

		if (isRangeInIgnoredRegion(range, containerRef.current)) {
			return;
		}

		const start = getTextOffset(containerRef.current, range.startContainer, range.startOffset);
		const end = getTextOffset(containerRef.current, range.endContainer, range.endOffset);

		setSelection({ text, start, end, range });
	}, []);

	useEffect(() => {
		const handleKeyUp = (event: KeyboardEvent) => {
			if (isTypingTarget(event)) {
				return;
			}
			setSelection(null);
			handleMouseUp();
		};
		document.addEventListener('keyup', handleKeyUp);
		return () => document.removeEventListener('keyup', handleKeyUp);
	}, [handleMouseUp]);

	const clearSelection = useCallback(() => setSelection(null), []);

	const containers = useMemoObject({
		containerRef,
		pageContainerRef,
	});

	const value = useMemoObject({
		selection,
		clearSelection,
		containerRef,
		pageContainerRef,
	});

	return (
		<SelectionContainersContext.Provider value={containers}>
			<SelectionContext.Provider value={value}>
				<div ref={containerRef} onMouseUp={handleMouseUp} style={{ display: 'contents' }}>
					{children}
				</div>
			</SelectionContext.Provider>
		</SelectionContainersContext.Provider>
	);
};
