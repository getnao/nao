import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MouseEvent, PointerEvent, ReactNode } from 'react';
import type { StoryElementAsk } from '@nao/shared/story-app';

import { STORY_OVERLAY_Z_INDEX, useCitedElementHighlight } from '@/hooks/use-cited-element-highlight';
import { cn } from '@/lib/utils';
import { describeElement, findInspectableElement } from '@/story-runtime/story-elements';

const CLIPPING_OVERFLOW = /^(auto|scroll|hidden|clip)$/;

interface StoryElementPickerProps {
	isPicking: boolean;
	storySlug?: string;
	onPick: (ask: StoryElementAsk) => void;
	children: ReactNode;
}

export function StoryElementPicker({ isPicking, storySlug, onPick, children }: StoryElementPickerProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const [pointedElement, setPointedElement] = useState<Element | null>(null);
	const hovered = isPicking ? pointedElement : null;
	useCitedElementHighlight(containerRef, storySlug);

	const findPickable = (target: EventTarget | null) => {
		const element = findInspectableElement(target);
		const isInStory = element && containerRef.current?.contains(element);
		return isInStory && !element.closest('[data-selection-ignore]') ? element : null;
	};

	const handlePointerOver = (event: PointerEvent) => {
		setPointedElement(findPickable(event.target));
	};

	/** A click picks the element instead of reaching the story's own handlers, such as links or chart legends. */
	const handleClickCapture = (event: MouseEvent) => {
		const element = isPicking && !hasTextSelection() ? findPickable(event.target) : null;
		if (!element || !containerRef.current) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		onPick(describeElement(element, containerRef.current));
	};

	const handleDoubleClickCapture = (event: MouseEvent) => {
		if (isPicking && findPickable(event.target)) {
			event.preventDefault();
			event.stopPropagation();
		}
	};

	return (
		<div
			ref={containerRef}
			className={cn('contents', isPicking && '[&_*]:cursor-pointer!')}
			onPointerOver={handlePointerOver}
			onPointerLeave={() => setPointedElement(null)}
			onClickCapture={handleClickCapture}
			onDoubleClickCapture={handleDoubleClickCapture}
		>
			{children}
			{hovered && <PickOutline element={hovered} />}
		</div>
	);
}

function PickOutline({ element }: { element: Element }) {
	const outlineRef = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const outline = outlineRef.current;
		if (!outline) {
			return;
		}
		const place = () => placeOver(outline, element);
		const options = { capture: true, passive: true };
		const resizeObserver = new ResizeObserver(place);
		place();
		resizeObserver.observe(element);
		for (const { ancestor } of clippingAncestors(element)) {
			resizeObserver.observe(ancestor);
		}
		window.addEventListener('scroll', place, options);
		window.addEventListener('resize', place, options);
		return () => {
			resizeObserver.disconnect();
			window.removeEventListener('scroll', place, options);
			window.removeEventListener('resize', place, options);
		};
	}, [element]);

	return createPortal(
		<div
			ref={outlineRef}
			style={{ zIndex: STORY_OVERLAY_Z_INDEX }}
			className='pointer-events-none fixed rounded-[var(--story-block-radius,6px)] border-[1.5px] border-primary bg-primary/5'
		/>,
		document.body,
	);
}

function placeOver(outline: HTMLElement, element: Element) {
	const rect = element.getBoundingClientRect();
	const visible = visibleRect(element, rect);
	Object.assign(outline.style, {
		top: `${rect.top}px`,
		left: `${rect.left}px`,
		width: `${rect.width}px`,
		height: `${rect.height}px`,
		clipPath: `inset(${visible.top - rect.top}px ${rect.right - visible.right}px ${rect.bottom - visible.bottom}px ${visible.left - rect.left}px)`,
	});
}

/** The outline is portaled out of the story, so it is cut where the story's scrolling ancestors cut the element. */
function visibleRect(element: Element, rect: DOMRect) {
	let { top, right, bottom, left } = rect;
	for (const { ancestor, clipsX, clipsY } of clippingAncestors(element)) {
		const bounds = ancestor.getBoundingClientRect();
		if (clipsY) {
			top = Math.max(top, bounds.top);
			bottom = Math.min(bottom, bounds.bottom);
		}
		if (clipsX) {
			left = Math.max(left, bounds.left);
			right = Math.min(right, bounds.right);
		}
	}
	return { top, right: Math.max(left, right), bottom: Math.max(top, bottom), left };
}

function clippingAncestors(element: Element) {
	const ancestors: { ancestor: Element; clipsX: boolean; clipsY: boolean }[] = [];
	for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
		const { overflowX, overflowY } = getComputedStyle(ancestor);
		const clipsX = CLIPPING_OVERFLOW.test(overflowX);
		const clipsY = CLIPPING_OVERFLOW.test(overflowY);
		if (clipsX || clipsY) {
			ancestors.push({ ancestor, clipsX, clipsY });
		}
	}
	return ancestors;
}

function hasTextSelection(): boolean {
	return window.getSelection()?.isCollapsed === false;
}
