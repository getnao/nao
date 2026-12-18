import { describe, expect, it } from 'vitest';
import type { ChatPanelSection } from '@nao/shared/types';
import { moveChatPanelSection, orderChatPanelSections, toggleChatPanelSection } from '@/lib/chat-panel-sections';

describe('orderChatPanelSections', () => {
	it('lists the shown sections in the user order, then the hidden ones', () => {
		expect(orderChatPanelSections(['budget', 'stories'])).toEqual([
			'budget',
			'stories',
			'queries',
			'charts',
			'files',
			'mentions',
			'contextWindow',
		]);
		expect(orderChatPanelSections([])).toEqual([
			'queries',
			'charts',
			'files',
			'stories',
			'mentions',
			'contextWindow',
			'budget',
		]);
	});
});

describe('toggleChatPanelSection', () => {
	const order: ChatPanelSection[] = ['budget', 'files', 'stories', 'queries', 'contextWindow'];

	it.each<[string, ChatPanelSection[], ChatPanelSection, boolean, ChatPanelSection[]]>([
		[
			'shows a section at its place in the order',
			['budget', 'stories'],
			'files',
			true,
			['budget', 'files', 'stories'],
		],
		[
			'hides a section and keeps the others in order',
			['budget', 'files', 'stories'],
			'files',
			false,
			['budget', 'stories'],
		],
	])('%s', (_, shown, section, isShown, expected) => {
		expect(toggleChatPanelSection(order, shown, section, isShown)).toEqual(expected);
	});
});

describe('moveChatPanelSection', () => {
	it('moves a section onto the place of the target', () => {
		expect(moveChatPanelSection(['stories', 'queries', 'contextWindow', 'budget'], 'budget', 'stories')).toEqual([
			'budget',
			'stories',
			'queries',
			'contextWindow',
		]);
	});

	it('keeps the order when the target is not in it', () => {
		expect(moveChatPanelSection(['stories', 'queries'], 'stories', 'files')).toEqual(['stories', 'queries']);
	});
});
