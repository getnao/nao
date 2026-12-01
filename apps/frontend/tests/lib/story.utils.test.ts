import { describe, expect, it } from 'vitest';

import { story as storyTool } from '@nao/shared/tools';
import type { UIMessage, UIToolPart } from '@nao/backend/chat';
import {
	findStoryDraft,
	findStoryIdBySlug,
	getStoryToolPartSlug,
	holdBackIncompleteStoryBlock,
} from '@/lib/story.utils';

describe('holdBackIncompleteStoryBlock', () => {
	const chart = '<chart query_id="q1" chart_type="bar" x_axis_key="month" />';

	it.each([
		{
			name: 'a half-written chart',
			code: `# Sales\n\n<chart query_id="q1" series='[{"da`,
			visible: '# Sales\n\n',
			pending: { type: 'chart' },
		},
		{
			name: 'a chart with a quoted ">"',
			code: 'Intro\n<chart title="a > b" query_id="q',
			visible: 'Intro\n',
			pending: { type: 'chart' },
		},
		{
			name: 'an open grid with widths',
			code: `Intro\n<grid widths="2,1">\n${chart}\n`,
			visible: 'Intro\n',
			pending: { type: 'grid', cols: 2, widths: [2, 1] },
		},
		{
			name: 'an open grid with cols',
			code: `Intro\n<grid cols="3">\n${chart}\n`,
			visible: 'Intro\n',
			pending: { type: 'grid', cols: 3, widths: null },
		},
		{
			name: 'an outer grid whose inner grid is closed',
			code: `Intro\n<grid cols="2">\n<grid cols="1">\n${chart}\n</grid>\n`,
			visible: 'Intro\n',
			pending: { type: 'grid', cols: 2, widths: null },
		},
		{
			name: 'a half-written grid tag',
			code: 'Intro\n<grid wid',
			visible: 'Intro\n',
			pending: { type: 'grid', cols: 2, widths: null },
		},
		{ name: 'a half-written filter', code: 'Intro\n<filter id="region" ty', visible: 'Intro\n', pending: null },
		{ name: 'a half-written tag name', code: 'Intro\n<cha', visible: 'Intro\n', pending: null },
	])('holds back $name', ({ code, visible, pending }) => {
		expect(holdBackIncompleteStoryBlock(code)).toEqual({ code: visible, pendingBlock: pending });
	});

	it.each([
		{ name: 'a complete chart', code: `# Sales\n\n${chart}` },
		{ name: 'a closed grid', code: `<grid widths="1,1">\n${chart}\n${chart}\n</grid>\n\nAfter` },
		{ name: 'plain text', code: '# Sales\n\nRevenue grew **12%' },
	])('keeps $name', ({ code }) => {
		expect(holdBackIncompleteStoryBlock(code)).toEqual({ code, pendingBlock: null });
	});
});

describe('findStoryDraft', () => {
	it('falls back to the last successful version when the latest story call failed', () => {
		const messages = [
			createStoryMessage({
				messageId: 'message-1',
				state: 'output-available',
				input: { id: 'sales', action: 'create', code: '# v1' },
				output: { success: true, id: 'sales', title: 'Sales', code: '# v1', version: 1 },
			}),
			createStoryMessage({
				messageId: 'message-2',
				state: 'output-error',
				input: { id: 'sales', action: 'replace', code: '# v2 cut off mid' },
			}),
		];

		expect(findStoryDraft(messages, 'sales')).toEqual({
			id: 'sales',
			title: 'Sales',
			code: '# v1',
			isStreaming: false,
		});
	});

	it('ignores a story of another chat under the same slug', () => {
		const messages = [
			createStoryMessage({
				messageId: 'message-1',
				state: 'output-available',
				input: { id: 'sales', action: 'create', code: '# this chat' },
				output: { success: true, id: 'sales', title: 'Sales', code: '# this chat', version: 1 },
			}),
			createStoryMessage({
				messageId: 'message-2',
				state: 'output-available',
				input: { id: 'story-uuid', action: 'replace', code: '# another chat' },
				output: {
					success: true,
					id: 'sales',
					title: 'Other sales',
					code: '# another chat',
					version: 4,
					story_chat_id: 'another-chat',
					story_id: 'story-uuid',
				},
			}),
		];

		expect(findStoryDraft(messages, 'sales')?.code).toBe('# this chat');
	});

	it('finds a streaming edit of the viewed story from its id', () => {
		const messages = [
			createStoryMessage({
				messageId: 'message-1',
				state: 'input-streaming',
				input: { id: 'story-uuid', action: 'replace', code: '# editing' },
			}),
		];

		expect(findStoryDraft(messages, 'sales', 'story-uuid')).toMatchObject({ id: 'sales', code: '# editing' });
		expect(findStoryDraft(messages, 'sales', 'other-uuid')).toBeNull();
	});

	it('returns no draft when the only story call failed', () => {
		const messages = [
			createStoryMessage({
				messageId: 'message-1',
				state: 'output-error',
				input: { id: 'sales', action: 'create', code: '# cut off mid' },
			}),
		];

		expect(findStoryDraft(messages, 'sales')).toBeNull();
	});

	it.each([
		{ name: 'its slug', input: { id: 'sales', action: 'create', title: 'Sales', code: '# streaming' } },
		{ name: 'its title', input: { action: 'create', title: 'Sales', code: '# streaming' } },
	])('prefers the streaming input of an in-progress create named by $name', ({ input }) => {
		const messages = [createStoryMessage({ messageId: 'message-1', state: 'input-streaming', input })];

		expect(findStoryDraft(messages, 'sales')).toEqual({
			id: 'sales',
			title: 'Sales',
			code: '# streaming',
			isStreaming: true,
		});
	});
});

describe('getStoryToolPartSlug', () => {
	it.each([
		{ name: 'its title is still streaming', state: 'input-streaming', input: { title: '売' }, slug: undefined },
		{ name: 'its content started', state: 'input-streaming', input: { title: '売上', code: '#' }, slug: '売上' },
		{ name: 'its input is complete', state: 'input-available', input: { title: '売上' }, slug: '売上' },
	])('names a create once $name', ({ state, input, slug }) => {
		const part = {
			type: 'tool-story',
			state,
			input: { action: 'create', ...input },
		} as unknown as UIToolPart<'story'>;

		expect(getStoryToolPartSlug(part)).toBe(slug && storyTool.toStorySlug(slug));
	});
});

describe('findStoryIdBySlug', () => {
	it('finds the id of a story of the conversation from its slug', () => {
		const messages = [
			createStoryMessage({
				messageId: 'message-1',
				state: 'output-available',
				input: { action: 'create', title: 'Sales', code: '# v1' },
				output: {
					success: true,
					id: 'sales',
					story_id: 'story-uuid',
					title: 'Sales',
					code: '# v1',
					version: 1,
				},
			}),
		];

		expect(findStoryIdBySlug(messages, 'sales')).toBe('story-uuid');
		expect(findStoryIdBySlug(messages, 'story-uuid')).toBeUndefined();
	});
});

function createStoryMessage({
	messageId,
	state,
	input,
	output,
}: {
	messageId: string;
	state: 'input-streaming' | 'output-error' | 'output-available';
	input: Record<string, unknown>;
	output?: Record<string, unknown>;
}) {
	return {
		id: messageId,
		role: 'assistant',
		parts: [{ type: 'tool-story', toolCallId: messageId, state, input, output }],
	} as unknown as UIMessage;
}
