/** Set on each mark, so the one under the pointer can be found without handlers of its own. */
export const MARK_ATTRIBUTE = 'data-nao-mark';

const GAP_TO_MARK = 8;
const GAP_TO_EDGE = 4;
/** The pointer itself, then around it: in a gap between marks, the card stays with a mark next to it. */
const REACH = 6;
const PROBES = [0, -REACH, REACH].flatMap((dy) => [0, -REACH, REACH].map((dx) => [dx, dy] as const));
const CLOSE_DELAY_MS = 120;
/** As long as the transition of `.nao-mark-tooltip`. */
const FADE_MS = 150;

type Side = 'above' | 'below';
type ShowCard = (mark: Element | null) => void;

/** The page has one card for all its marks: it glides from one to the next instead of closing and opening again. */
const marks = new Map<string, ShowCard>();
let layer: HTMLElement | null = null;
let shown: { mark: Element; showCard: ShowCard } | null = null;
let isOpen = false;
let side: Side = 'above';
let timer: ReturnType<typeof setTimeout> | undefined;
let stopListening: (() => void) | undefined;

/** `showCard` gets the mark to draw the card for, then null once another mark took over or the card faded out. */
export function registerMark(id: string, showCard: ShowCard): () => void {
	if (marks.size === 0) {
		stopListening = listenToPointer();
	}
	marks.set(id, showCard);
	return () => {
		marks.delete(id);
		if (shown?.showCard === showCard) {
			fadeOut();
			shown = null;
		}
		if (marks.size === 0) {
			stopListening?.();
		}
	};
}

export function tooltipLayer(): HTMLElement {
	if (!layer?.isConnected) {
		layer = document.createElement('div');
		layer.className = 'nao-mark-tooltip';
		document.body.append(layer);
	}
	return layer;
}

/** Called once the card has its content, as its size decides where it fits. */
export function placeTooltip(mark: Element) {
	if (!isOpen || shown?.mark !== mark) {
		return;
	}
	const card = tooltipLayer();
	const isVisible = Number(getComputedStyle(card).opacity) > 0;
	const { width, height } = card.getBoundingClientRect();
	const { clientWidth, clientHeight } = document.documentElement;
	const anchor = mark.getBoundingClientRect();
	const tops = { above: anchor.top - GAP_TO_MARK - height, below: anchor.bottom + GAP_TO_MARK };
	const fits = { above: tops.above >= GAP_TO_EDGE, below: tops.below + height <= clientHeight - GAP_TO_EDGE };

	side = pickSide(isVisible ? side : 'above', fits);
	const top = keepInside(tops[side], clientHeight - height);
	const left = keepInside(anchor.left + (anchor.width - width) / 2, clientWidth - width);
	card.toggleAttribute('data-gliding', isVisible);
	card.toggleAttribute('data-open', true);
	card.style.transform = `translate(${Math.round(left) + width / 2}px, ${Math.round(top)}px) translateX(-50%)`;
}

/** Changing side makes the card jump over the marks, so it stays on its side for as long as it fits there. */
function pickSide(current: Side, fits: Record<Side, boolean>): Side {
	const other = current === 'above' ? 'below' : 'above';
	return !fits[current] && fits[other] ? other : current;
}

function keepInside(position: number, end: number): number {
	return Math.max(GAP_TO_EDGE, Math.min(position, end - GAP_TO_EDGE));
}

function listenToPointer(): () => void {
	const listening = new AbortController();
	const { signal } = listening;
	document.addEventListener('pointermove', followPointer, { signal });
	document.addEventListener('pointerdown', followPointer, { signal });
	document.addEventListener('focusin', followFocus, { signal });
	document.addEventListener('focusout', closeSoon, { signal });
	document.addEventListener('scroll', fadeOut, { signal, capture: true, passive: true });
	document.documentElement.addEventListener('mouseleave', closeSoon, { signal });
	return () => listening.abort();
}

function followPointer({ clientX, clientY }: PointerEvent) {
	for (const [dx, dy] of PROBES) {
		const mark = closestMark(document.elementFromPoint(clientX + dx, clientY + dy));
		if (mark) {
			open(mark);
			return;
		}
	}
	closeSoon();
}

function followFocus({ target }: FocusEvent) {
	const mark = closestMark(target as Element);
	if (mark) {
		open(mark);
	}
}

function closestMark(element: Element | null): Element | null {
	return element?.closest(`[${MARK_ATTRIBUTE}]`) ?? null;
}

function open(mark: Element) {
	const showCard = marks.get(mark.getAttribute(MARK_ATTRIBUTE) ?? '');
	if (!showCard) {
		return;
	}
	stopTimer();
	const isReopened = !isOpen;
	isOpen = true;
	if (shown?.mark !== mark) {
		shown?.showCard(null);
		shown = { mark, showCard };
		showCard(mark);
	} else if (isReopened) {
		placeTooltip(mark);
	}
}

function closeSoon() {
	if (isOpen) {
		timer ??= setTimeout(fadeOut, CLOSE_DELAY_MS);
	}
}

function fadeOut() {
	if (!isOpen) {
		return;
	}
	isOpen = false;
	layer?.toggleAttribute('data-open', false);
	stopTimer();
	timer = setTimeout(() => {
		shown?.showCard(null);
		shown = null;
	}, FADE_MS);
}

function stopTimer() {
	clearTimeout(timer);
	timer = undefined;
}
