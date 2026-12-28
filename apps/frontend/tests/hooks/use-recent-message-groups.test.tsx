// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react';
import { StickToBottom } from 'use-stick-to-bottom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stubIntersectionObserver, stubResizeObserver } from '../helpers/browser-stubs';
import type { UIMessage } from '@nao/backend/chat';
import type { MessageGroup } from '@/types/ai';
import { useRecentMessageGroups } from '@/hooks/use-recent-message-groups';
import { completeToolCallReveal, requestToolCallReveal } from '@/stores/tool-call-reveal';

let revealOlderGroups: () => void;

beforeEach(() => {
	stubResizeObserver();
	revealOlderGroups = stubIntersectionObserver();
});

afterEach(() => {
	cleanup();
});

describe('useRecentMessageGroups', () => {
	it('shows the latest ten groups and mounts ten more once the reader reaches the top', () => {
		const { result } = renderGroups(createGroups(25));
		expect(shownIds(result.current.shownGroups)).toEqual(range(15, 25));
		expect(result.current.hasOlderGroups).toBe(true);

		act(() => revealOlderGroups());

		expect(shownIds(result.current.shownGroups)).toEqual(range(5, 25));
	});

	it('keeps the reader at the same distance from the bottom when older turns mount', () => {
		const { result, getByTestId } = renderGroups(createGroups(25));
		const scrollElement = getByTestId('older-groups-sentinel').parentElement!.parentElement!;
		let scrollTop = 50;
		Object.defineProperties(scrollElement, {
			scrollHeight: { configurable: true, get: () => result.current.shownGroups.length * 100 },
			clientHeight: { configurable: true, get: () => 5000 },
			scrollTop: { configurable: true, get: () => scrollTop, set: (value: number) => (scrollTop = value) },
		});

		act(() => revealOlderGroups());

		expect(result.current.shownGroups).toHaveLength(20);
		expect(scrollTop).toBe(1050);
	});

	it('shows every group when disabled', () => {
		const { result } = renderGroups(createGroups(25), false);

		expect(result.current.shownGroups).toHaveLength(25);
		expect(result.current.hasOlderGroups).toBe(false);
	});

	it('keeps the oldest shown group when new turns arrive', () => {
		const { result, rerender } = renderGroups(createGroups(25));

		rerender({ groups: createGroups(27) });

		expect(shownIds(result.current.shownGroups)).toEqual(range(15, 27));
	});

	it.each([
		['tool call', 'call-3'],
		['file sent with a message', 'user-3:document-0'],
	])('mounts the groups down to a %s asked to be revealed', (_label, targetId) => {
		const { result } = renderGroups(createGroups(25));

		let requestId = 0;
		act(() => {
			requestId = requestToolCallReveal(targetId);
		});
		completeToolCallReveal(requestId);

		expect(shownIds(result.current.shownGroups)).toEqual(range(3, 25));
	});
});

function renderGroups(groups: MessageGroup[], isEnabled = true) {
	const result = { current: undefined as unknown as ReturnType<typeof useRecentMessageGroups> };
	const Harness = ({ groups: currentGroups }: { groups: MessageGroup[] }) => {
		result.current = useRecentMessageGroups(currentGroups, isEnabled);
		return <div ref={result.current.olderGroupsSentinelRef} data-testid='older-groups-sentinel' />;
	};
	const { rerender, getByTestId } = render(
		<StickToBottom>
			<StickToBottom.Content>
				<Harness groups={groups} />
			</StickToBottom.Content>
		</StickToBottom>,
	);
	return {
		result,
		getByTestId,
		rerender: ({ groups: nextGroups }: { groups: MessageGroup[] }) =>
			rerender(
				<StickToBottom>
					<StickToBottom.Content>
						<Harness groups={nextGroups} />
					</StickToBottom.Content>
				</StickToBottom>,
			),
	};
}

function createGroups(count: number): MessageGroup[] {
	return range(0, count).map((index) => ({
		userMessage: {
			id: `user-${index}`,
			role: 'user',
			parts: [
				{ type: 'text', text: `Question ${index}` },
				{ type: 'file', url: `/home/uploads/sales-${index}.csv`, mediaType: 'text/csv' },
			],
		},
		assistantMessages: [
			{
				id: `assistant-${index}`,
				role: 'assistant',
				parts: [{ type: 'tool-execute_sql', toolCallId: `call-${index}`, state: 'input-available' }],
			} as unknown as UIMessage,
		],
	})) as MessageGroup[];
}

function shownIds(groups: MessageGroup[]): number[] {
	return groups.map((group) => Number(group.userMessage?.id.replace('user-', '')));
}

function range(start: number, end: number): number[] {
	return Array.from({ length: end - start }, (_, index) => start + index);
}
