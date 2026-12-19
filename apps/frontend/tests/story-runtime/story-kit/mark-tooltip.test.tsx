// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MarkTooltip } from '@/story-runtime/story-kit/mark-tooltip';

const PAGE = { width: 696, height: 400 };
const CARD = { width: 140, height: 60 };
const MARK = { width: 80, height: 24 };
const FAR_AWAY = { x: 690, y: 390 };

type Position = { x: number; y: number };

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(PAGE.width);
	vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(PAGE.height);
	vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
		const [x, y] = (this.getAttribute('data-at') ?? '0,0').split(',').map(Number);
		const size = this.hasAttribute('data-at') ? MARK : CARD;
		return new DOMRect(x, y, size.width, size.height);
	});
	document.elementFromPoint = (x, y) =>
		[...document.querySelectorAll('[data-at]')].find((mark) => {
			const { left, right, top, bottom } = mark.getBoundingClientRect();
			return x >= left && x < right && y >= top && y < bottom;
		}) ?? document.body;
});

afterEach(() => {
	cleanup();
	vi.runAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	Reflect.deleteProperty(document, 'elementFromPoint');
	layer()?.remove();
});

describe('MarkTooltip', () => {
	it.each([
		['above the mark, centred on it', { x: 300, y: 200 }, { left: 270, top: 132 }],
		['below a mark at the top of the page', { x: 300, y: 10 }, { left: 270, top: 42 }],
		['inside the left edge', { x: 0, y: 200 }, { left: 4, top: 132 }],
		['inside the right edge', { x: 616, y: 200 }, { left: 552, top: 132 }],
	])('places the card %s', (_, position, expected) => {
		const { container } = renderMarks({ first: position });

		hover(position);

		expect(screen.getByRole('tooltip').textContent).toBe('firstNew stars12');
		expect(cardPosition()).toEqual(expected);
		expect(container.contains(screen.getByRole('tooltip'))).toBe(false);
	});

	it('moves one card from a mark to the next, and keeps it open in the gap between them', () => {
		const [first, second] = [
			{ x: 100, y: 200 },
			{ x: 184, y: 200 },
		];
		renderMarks({ first, second });
		hover(first);
		const card = layer();

		movePointer({ x: 182, y: 210 });
		wait(5000);
		expect(isOpen()).toBe(true);

		hover(second);
		expect(layer()).toBe(card);
		expect(cards()).toEqual(['secondNew stars12']);
		expect(cardPosition()).toEqual({ left: 154, top: 132 });
	});

	it('follows the pointer along the gap between two rows', () => {
		renderMarks({ first: { x: 100, y: 200 }, second: { x: 184, y: 200 }, third: { x: 268, y: 200 } });
		const gap = 226;

		for (let x = 110; x < 340; x += 10) {
			movePointer({ x, y: gap });
			wait(50);
			expect(isOpen()).toBe(true);
		}

		expect(cards()).toEqual(['thirdNew stars12']);
	});

	it('stays on its side of the marks while it fits there', () => {
		const [first, second, last] = [10, 200, 370].map((y) => ({ x: 300, y }));
		renderMarks({ first, second, last });
		hover(first);
		layer()!.style.opacity = '1';

		hover(second);
		expect(cardPosition().top).toBe(232);
		hover(last);
		expect(cardPosition().top).toBe(302);
	});

	it.each([
		['the pointer stops away from the marks', () => movePointer(FAR_AWAY)],
		['the pointer leaves the page', () => fireEvent.mouseLeave(document.documentElement)],
	])('fades out, then empties, when %s', (_, leave) => {
		renderMarks({ first: { x: 100, y: 200 } });
		hover({ x: 100, y: 200 });

		leave();
		expect(isOpen()).toBe(true);
		wait(120);
		expect(isOpen()).toBe(false);
		expect(cards()).toHaveLength(1);
		wait(150);
		expect(cards()).toHaveLength(0);
	});

	it('closes while the pointer keeps moving away from the marks', () => {
		renderMarks({ first: { x: 100, y: 200 } });
		hover({ x: 100, y: 200 });

		for (let step = 0; step < 4; step++) {
			movePointer({ x: 400 + step * 10, y: 20 });
			wait(40);
		}

		expect(isOpen()).toBe(false);
	});

	it('opens again on a mark hovered while its card fades out', () => {
		renderMarks({ first: { x: 100, y: 200 } });
		hover({ x: 100, y: 200 });
		movePointer(FAR_AWAY);
		wait(200);
		expect(isOpen()).toBe(false);

		hover({ x: 100, y: 200 });
		wait(5000);
		expect(isOpen()).toBe(true);
		expect(cards()).toHaveLength(1);
	});

	it('opens on focus and closes on blur', () => {
		renderMarks({ first: { x: 100, y: 200 } });

		act(() => screen.getByTestId('first').focus());
		expect(isOpen()).toBe(true);

		act(() => screen.getByTestId('first').blur());
		wait(120);
		expect(isOpen()).toBe(false);
	});

	it('closes with a mark that leaves the page, and stops following the pointer once none is left', () => {
		const { unmount } = renderMarks({ first: { x: 100, y: 200 } });
		hover({ x: 100, y: 200 });
		const findElement = vi.spyOn(document, 'elementFromPoint');

		unmount();
		movePointer({ x: 100, y: 200 });

		expect(isOpen()).toBe(false);
		expect(findElement).not.toHaveBeenCalled();
	});
});

function renderMarks(marks: Record<string, Position>) {
	return render(
		<>
			{Object.entries(marks).map(([name, { x, y }]) => (
				<MarkTooltip key={name} title={name} rows={{ 'New stars': 12 }}>
					<button data-testid={name} data-at={`${x},${y}`} />
				</MarkTooltip>
			))}
		</>,
	);
}

function hover({ x, y }: Position) {
	movePointer({ x: x + MARK.width / 2, y: y + MARK.height / 2 });
}

function movePointer({ x, y }: Position) {
	act(() => {
		document.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y }));
	});
}

function wait(duration: number) {
	act(() => {
		vi.advanceTimersByTime(duration);
	});
}

function layer() {
	return document.querySelector<HTMLElement>('.nao-mark-tooltip');
}

function isOpen() {
	return layer()!.hasAttribute('data-open');
}

function cards() {
	return screen.queryAllByRole('tooltip').map((tooltip) => tooltip.textContent);
}

function cardPosition() {
	const [, centre, top] = layer()!.style.transform.match(/translate\((.+)px, (.+)px\)/)!;
	return { left: Number(centre) - CARD.width / 2, top: Number(top) };
}
