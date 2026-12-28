import { describe, expect, it } from 'vitest';

import type { UIMessage, UIMessagePart } from '@nao/backend/chat';
import type { GroupedMessagePart } from '@/types/ai';
import {
	areGroupedMessagePartsEqual,
	checkAssistantMessageHasContent,
	getGroupedPartKeys,
	groupToolCalls,
	hasManagedCreditsForRequest,
	isOnboardingContextRequestMessage,
	ONBOARDING_CONTEXT_REQUEST_PREFIX,
	parseChatAllowanceExhaustedError,
	parseManagedCreditsError,
	usesChatAllowance,
} from '@/lib/ai';

const PROGRESS_UPDATE = {
	type: 'reasoning',
	text: 'Found 99 orders, charting them next.',
	state: 'done',
	providerMetadata: { anthropic: { signature: 'sig', progressUpdate: true } },
} as UIMessagePart;
const HIDDEN_REASONING = {
	type: 'reasoning',
	text: '',
	state: 'done',
	providerMetadata: { anthropic: { signature: 'sig' } },
} as UIMessagePart;
const FOLLOW_UPS = {
	type: 'tool-suggest_follow_ups',
	toolCallId: 'call-2',
	state: 'output-available',
} as UIMessagePart;

const createToolPart = (overrides: Record<string, unknown> = {}): GroupedMessagePart =>
	({
		type: 'dynamic-tool',
		toolName: 'display_chart',
		toolCallId: 'call-1',
		state: 'output-available',
		input: {},
		output: {},
		...overrides,
	}) as unknown as GroupedMessagePart;

describe('areGroupedMessagePartsEqual', () => {
	it('treats deeply equal settled tool inputs with different identities as equal', () => {
		const left = createToolPart({ input: { chart: { title: 'Revenue' }, series: ['sales'] } });
		const right = createToolPart({ input: { chart: { title: 'Revenue' }, series: ['sales'] } });

		expect(areGroupedMessagePartsEqual(left, right)).toBe(true);
	});

	it('treats a nested settled tool input change as different', () => {
		const left = createToolPart({ input: { chart: { title: 'Revenue' } } });
		const right = createToolPart({ input: { chart: { title: 'Profit' } } });

		expect(areGroupedMessagePartsEqual(left, right)).toBe(false);
	});

	it('treats a changed tool state as different', () => {
		const part = createToolPart();
		const changed = { ...part, state: 'output-error' } as GroupedMessagePart;

		expect(areGroupedMessagePartsEqual(part, changed)).toBe(false);
	});

	it('treats settled execute_sql parts with different output revisions as different', () => {
		const input = { sql_query: 'select revenue' };
		const left = createToolPart({ type: 'tool-execute_sql', input, output: { revision: 1 } });
		const right = createToolPart({ type: 'tool-execute_sql', input, output: { revision: 2 } });

		expect(areGroupedMessagePartsEqual(left, right)).toBe(false);
	});

	it('ignores changed output references for settled tools without revisions', () => {
		const left = createToolPart({ output: { result: 'first' } });
		const right = createToolPart({ output: { result: 'second' } });

		expect(areGroupedMessagePartsEqual(left, right)).toBe(true);
	});

	it('treats a transition to a settled state as different', () => {
		const left = createToolPart({ state: 'input-available' });
		const right = createToolPart({ state: 'output-available' });

		expect(areGroupedMessagePartsEqual(left, right)).toBe(false);
	});

	it('treats changed output references for non-settled tools as different', () => {
		const left = createToolPart({ state: 'input-available', output: {} });
		const right = createToolPart({ state: 'input-available', output: {} });

		expect(areGroupedMessagePartsEqual(left, right)).toBe(false);
	});

	it('treats changed text as different', () => {
		const left = { type: 'text', text: 'Before' } as GroupedMessagePart;
		const right = { type: 'text', text: 'After' } as GroupedMessagePart;

		expect(areGroupedMessagePartsEqual(left, right)).toBe(false);
	});

	it('treats text with different states as different', () => {
		const left = { type: 'text', text: 'Answer', state: 'streaming' } as GroupedMessagePart;
		const right = { type: 'text', text: 'Answer', state: 'done' } as GroupedMessagePart;

		expect(areGroupedMessagePartsEqual(left, right)).toBe(false);
	});

	it('treats equal text and state with different object identities as equal', () => {
		const left = { type: 'text', text: 'Answer', state: 'done' } as GroupedMessagePart;
		const right = { type: 'text', text: 'Answer', state: 'done' } as GroupedMessagePart;

		expect(areGroupedMessagePartsEqual(left, right)).toBe(true);
	});

	it('treats reasoning with different states as different', () => {
		const left = { type: 'reasoning', text: 'Working', state: 'streaming' } as GroupedMessagePart;
		const right = { type: 'reasoning', text: 'Working', state: 'done' } as GroupedMessagePart;

		expect(areGroupedMessagePartsEqual(left, right)).toBe(false);
	});

	it('treats equal reasoning and state with different object identities as equal', () => {
		const left = { type: 'reasoning', text: 'Working', state: 'done' } as GroupedMessagePart;
		const right = { type: 'reasoning', text: 'Working', state: 'done' } as GroupedMessagePart;

		expect(areGroupedMessagePartsEqual(left, right)).toBe(true);
	});

	it('compares text parts without state safely', () => {
		const left = { type: 'text', text: 'Answer' } as GroupedMessagePart;
		const right = { type: 'text', text: 'Answer' } as GroupedMessagePart;

		expect(() => areGroupedMessagePartsEqual(left, right)).not.toThrow();
		expect(areGroupedMessagePartsEqual(left, right)).toBe(true);
	});

	it('defaults unknown part types to different', () => {
		const unknown = { type: 'unknown' } as unknown as GroupedMessagePart;

		expect(areGroupedMessagePartsEqual(unknown, unknown)).toBe(false);
	});

	it('treats a tool group with a changed child as different', () => {
		const input = {};
		const output = {};
		const left = {
			type: 'tool-group',
			parts: [createToolPart({ input, output })],
		} as GroupedMessagePart;
		const right = {
			type: 'tool-group',
			parts: [createToolPart({ input, output, state: 'output-error' })],
		} as GroupedMessagePart;

		expect(areGroupedMessagePartsEqual(left, right)).toBe(false);
	});
});

const createStoryPart = (
	toolCallId: string,
	overrides: { input?: Record<string, unknown>; output?: Record<string, unknown>; state?: string } = {},
): UIMessagePart =>
	({
		type: 'tool-story',
		toolCallId,
		state: overrides.state ?? 'output-available',
		input: 'input' in overrides ? overrides.input : { action: 'create', id: 'revenue' },
		output: 'output' in overrides ? overrides.output : { success: true, id: 'revenue', version: 1 },
	}) as unknown as UIMessagePart;

const createQueryPart = (toolCallId: string): UIMessagePart =>
	({
		type: 'tool-execute_sql',
		toolCallId,
		state: 'output-available',
		input: { name: toolCallId, sql_query: 'select 1' },
		output: { row_count: 1 },
	}) as unknown as UIMessagePart;

const createPagePart = (type: 'tool-page_preview' | 'tool-page_render', errors: string[] = []): UIMessagePart =>
	({
		type,
		toolCallId: `${type}-${errors.length}`,
		state: 'output-available',
		input: {},
		output: { _version: '1', errors },
	}) as unknown as UIMessagePart;

describe('inline pages', () => {
	const note = { type: 'text', text: 'This renders correctly.', state: 'done' } as UIMessagePart;
	const noteAsWork = { type: 'reasoning', text: 'This renders correctly.', state: 'done' };
	const query = createQueryPart('call-1');
	const preview = createPagePart('tool-page_preview');
	const failedPreview = createPagePart('tool-page_preview', ['boom']);
	const page = createPagePart('tool-page_render');

	it.each(['focused', 'compact'] as const)(
		'leaves only the page of a checked one, with the note before it among the work (%s)',
		(density) => {
			const [work, ...rest] = groupToolCalls([query, preview, note, page], density);

			expect(work).toMatchObject({ parts: [query, noteAsWork] });
			expect(rest).toEqual([page]);
		},
	);

	it('keeps a preview that found issues, and one still running, among the work', () => {
		expect(groupToolCalls([failedPreview, preview], 'compact')).toEqual([
			{ type: 'tool-group', parts: [failedPreview, preview] },
		]);
	});
});

describe('story actions', () => {
	it('keeps the card on the latest action and turns earlier ones on the same story into status lines', () => {
		const created = createStoryPart('call-1');
		const updated = createStoryPart('call-2', {
			input: { action: 'update', id: 'revenue' },
			output: { success: true, id: 'revenue', version: 2 },
		});
		const text = { type: 'text', text: 'Done.', state: 'done' } as UIMessagePart;

		expect(groupToolCalls([created, text, updated])).toEqual([
			{ type: 'story-status', part: created },
			text,
			updated,
		]);
	});

	it('keeps one card per story', () => {
		const revenue = createStoryPart('call-1');
		const churn = createStoryPart('call-2', {
			input: { action: 'create', id: 'churn' },
			output: { success: true, id: 'churn', version: 1 },
		});

		expect(groupToolCalls([revenue, churn])).toEqual([revenue, churn]);
	});

	it('keeps one card per story when stories of other chats share a slug', () => {
		const ownStory = createStoryPart('call-1', {
			input: { action: 'update', id: 'own-story-id' },
			output: { success: true, id: 'revenue', version: 2, story_id: 'own-story-id' },
		});
		const otherChatStory = createStoryPart('call-2', {
			input: { action: 'update', id: 'other-story-id' },
			output: { success: true, id: 'revenue', version: 4, story_id: 'other-story-id' },
		});

		expect(groupToolCalls([ownStory, otherChatStory])).toEqual([ownStory, otherChatStory]);
	});

	it('demotes a failed create once the story it retried exists', () => {
		const failed = createStoryPart('call-1', {
			output: { success: false, id: 'revenue', version: 0, error: '"code" and "title" are required' },
		});
		const created = createStoryPart('call-2', {
			output: { success: true, id: 'revenue', version: 1, story_id: 'story-id' },
		});

		expect(groupToolCalls([failed, created])).toEqual([{ type: 'story-status', part: failed }, created]);
	});

	it('demotes a failed attempt once a later action on the story exists', () => {
		const failed = createStoryPart('call-1', {
			input: { action: 'update', id: 'revenue' },
			output: { success: false, id: 'revenue', error: 'Search string not found' },
		});
		const retried = createStoryPart('call-2', { input: { action: 'replace', id: 'revenue' } });

		expect(groupToolCalls([failed, retried])).toEqual([{ type: 'story-status', part: failed }, retried]);
	});

	it('keeps a story card until the streaming edit that follows names its slug in its output', () => {
		const created = createStoryPart('call-1');
		const streaming = createStoryPart('call-2', {
			state: 'input-streaming',
			input: { action: 'update', id: 'story-id' },
			output: undefined,
		});

		expect(groupToolCalls([created, streaming])).toEqual([created, streaming]);
	});

	it('leaves a story action whose id is not known yet as a card', () => {
		const created = createStoryPart('call-1');
		const unknown = createStoryPart('call-2', { state: 'input-streaming', input: {}, output: undefined });

		expect(groupToolCalls([created, unknown])).toEqual([created, unknown]);
	});

	it('groups a superseded story action with queries that immediately follow it', () => {
		const created = createStoryPart('call-1');
		const firstQuery = createQueryPart('query-1');
		const secondQuery = createQueryPart('query-2');
		const updated = createStoryPart('call-2', {
			input: { action: 'update', id: 'revenue' },
			output: { success: true, id: 'revenue', version: 2 },
		});

		expect(groupToolCalls([created, firstQuery, secondQuery, updated])).toEqual([
			{ type: 'story-query-group', parts: [{ type: 'story-status', part: created }, firstQuery, secondQuery] },
			updated,
		]);
	});

	it('groups a superseded story action with queries that immediately precede it', () => {
		const firstQuery = createQueryPart('query-1');
		const secondQuery = createQueryPart('query-2');
		const created = createStoryPart('call-1');
		const updated = createStoryPart('call-2', {
			input: { action: 'update', id: 'revenue' },
			output: { success: true, id: 'revenue', version: 2 },
		});

		expect(groupToolCalls([firstQuery, secondQuery, created, updated])).toEqual([
			{ type: 'story-query-group', parts: [firstQuery, secondQuery, { type: 'story-status', part: created }] },
			updated,
		]);
	});

	it('groups multiple superseded story actions and their adjacent queries into one foldable', () => {
		const created = createStoryPart('call-1');
		const firstQuery = createQueryPart('query-1');
		const refined = createStoryPart('call-2', {
			input: { action: 'replace', id: 'revenue' },
			output: { success: true, id: 'revenue', version: 2 },
		});
		const secondQuery = createQueryPart('query-2');
		const updated = createStoryPart('call-3', {
			input: { action: 'update', id: 'revenue' },
			output: { success: true, id: 'revenue', version: 3 },
		});

		expect(groupToolCalls([created, firstQuery, refined, secondQuery, updated])).toEqual([
			{
				type: 'story-query-group',
				parts: [
					{ type: 'story-status', part: created },
					firstQuery,
					{ type: 'story-status', part: refined },
					secondQuery,
				],
			},
			updated,
		]);
	});

	it('groups consecutive superseded story actions without queries into one foldable', () => {
		const created = createStoryPart('call-1');
		const refined = createStoryPart('call-2', {
			input: { action: 'replace', id: 'revenue' },
			output: { success: true, id: 'revenue', version: 2 },
		});
		const updated = createStoryPart('call-3', {
			input: { action: 'update', id: 'revenue' },
			output: { success: true, id: 'revenue', version: 3 },
		});
		const latest = createStoryPart('call-4', {
			input: { action: 'update', id: 'revenue' },
			output: { success: true, id: 'revenue', version: 4 },
		});

		expect(groupToolCalls([created, refined, updated, latest])).toEqual([
			{
				type: 'story-query-group',
				parts: [
					{ type: 'story-status', part: created },
					{ type: 'story-status', part: refined },
					{ type: 'story-status', part: updated },
				],
			},
			latest,
		]);
	});

	it('does not group a single superseded story action without queries', () => {
		const created = createStoryPart('call-1');
		const updated = createStoryPart('call-2', {
			input: { action: 'update', id: 'revenue' },
			output: { success: true, id: 'revenue', version: 2 },
		});

		expect(groupToolCalls([created, updated])).toEqual([{ type: 'story-status', part: created }, updated]);
	});

	it('compares status lines by their underlying tool call', () => {
		const created = createStoryPart('call-1');
		const asStatus = { type: 'story-status', part: created } as GroupedMessagePart;
		const changed = {
			type: 'story-status',
			part: { ...created, state: 'output-error' },
		} as GroupedMessagePart;

		expect(areGroupedMessagePartsEqual(asStatus, { ...asStatus } as GroupedMessagePart)).toBe(true);
		expect(areGroupedMessagePartsEqual(asStatus, changed)).toBe(false);
		expect(areGroupedMessagePartsEqual(asStatus, created as GroupedMessagePart)).toBe(false);
	});
});

describe('query runs', () => {
	it('keeps queries in one group when several notes sit between them', () => {
		const firstQuery = createQueryPart('query-1');
		const firstNote = { type: 'reasoning', text: 'Checking totals', state: 'done' } as UIMessagePart;
		const secondNote = { type: 'reasoning', text: 'Now by region', state: 'done' } as UIMessagePart;
		const secondQuery = createQueryPart('query-2');

		expect(groupToolCalls([firstQuery, firstNote, secondNote, secondQuery])).toEqual([
			{ type: 'query-group', parts: [firstQuery, firstNote, secondNote, secondQuery] },
		]);
	});
});

describe('getGroupedPartKeys', () => {
	const text = { type: 'text', text: 'Here is what I found' } as UIMessagePart;
	const keysOf = (parts: UIMessagePart[]) => getGroupedPartKeys(groupToolCalls(parts));

	it('keeps the key of a query card when the next query folds it into a group', () => {
		expect(keysOf([text, createQueryPart('query-1')])).toEqual(['text-0', 'query-1']);
		expect(keysOf([text, createQueryPart('query-1'), createQueryPart('query-2')])).toEqual(['text-0', 'query-1']);
	});

	it('keeps the key of later parts when earlier ones are regrouped', () => {
		const query = createQueryPart('query-1');
		const created = createStoryPart('call-1');
		const updated = createStoryPart('call-2', { input: { action: 'update', id: 'revenue' } });

		expect(keysOf([query, created, text])).toEqual(['query-1', 'call-1', 'text-0']);
		expect(keysOf([query, created, text, updated])).toEqual(['query-1', 'text-0', 'call-2']);
	});

	it('keeps the key of a reasoning group when its first tool arrives', () => {
		const reasoning = { type: 'reasoning', text: 'Looking at orders', state: 'done' } as UIMessagePart;
		const readPart = createToolPart({ type: 'tool-read', toolName: 'read' }) as UIMessagePart;

		expect(keysOf([reasoning, PROGRESS_UPDATE])).toEqual(['reasoning-0']);
		expect(keysOf([reasoning, PROGRESS_UPDATE, readPart])).toEqual(['reasoning-0']);
	});
});

describe('onboarding command grouping', () => {
	it.each(['compact', 'detailed'] as const)('keeps commands outside the explored group in %s mode', (density) => {
		const readPart = createToolPart({ type: 'tool-read', toolName: 'read' }) as UIMessagePart;
		const commandPart = createToolPart({
			type: 'tool-onboarding_command',
			toolName: 'onboarding_command',
		}) as UIMessagePart;

		expect(groupToolCalls([readPart, commandPart, readPart], density)).toEqual([readPart, commandPart, readPart]);
	});
});

describe('progress updates', () => {
	it('collapses a progress update into the tool group like any reasoning', () => {
		const readPart = createToolPart({ type: 'tool-read', toolName: 'read' }) as UIMessagePart;
		const grouped = groupToolCalls([HIDDEN_REASONING, PROGRESS_UPDATE, readPart, readPart]);

		expect(grouped).toHaveLength(1);
		expect(grouped[0]).toMatchObject({
			type: 'tool-group',
			parts: [PROGRESS_UPDATE, readPart, readPart],
		});
	});

	it('hides a progress update the backend promoted to the visible answer', () => {
		const answer = { type: 'text', text: 'Found 99 orders, charting them next.', state: 'done' } as UIMessagePart;
		const grouped = groupToolCalls([HIDDEN_REASONING, PROGRESS_UPDATE, answer, FOLLOW_UPS]);

		expect(grouped).toEqual([answer, FOLLOW_UPS]);
	});

	it('keeps a progress update whose text differs from the answer that follows', () => {
		const answer = { type: 'text', text: 'A different answer.', state: 'done' } as UIMessagePart;
		const grouped = groupToolCalls([PROGRESS_UPDATE, answer]);

		expect(grouped).toEqual([PROGRESS_UPDATE, answer]);
	});

	it('counts a progress update as content, unlike hidden reasoning', () => {
		const withUpdate = { role: 'assistant', parts: [HIDDEN_REASONING, PROGRESS_UPDATE, FOLLOW_UPS] } as UIMessage;
		const withoutUpdate = { role: 'assistant', parts: [HIDDEN_REASONING, FOLLOW_UPS] } as UIMessage;

		expect(checkAssistantMessageHasContent(withUpdate)).toBe(true);
		expect(checkAssistantMessageHasContent(withoutUpdate)).toBe(false);
	});
});

describe('focused density', () => {
	const readPart = createToolPart({ type: 'tool-read', toolName: 'read' }) as UIMessagePart;
	const chartPart = createToolPart({ toolCallId: 'chart-1' }) as UIMessagePart;
	const textPart = (text: string) => ({ type: 'text', text, state: 'done' }) as UIMessagePart;
	const asNote = (text: string) => ({ type: 'reasoning', text, state: 'done' });

	it('folds tools and notes written between them, and keeps the answer visible', () => {
		const answer = textPart('Revenue grew 12%.');
		const grouped = groupToolCalls([textPart('Checking orders.'), readPart, readPart, answer], 'focused');

		expect(grouped).toEqual([
			{ type: 'work-fold', parts: [asNote('Checking orders.'), readPart, readPart], endsWithWork: false },
			answer,
		]);
	});

	it.each([
		['text', textPart('Here is revenue by month:')],
		['progress update', PROGRESS_UPDATE],
	])('keeps a chart with the %s introducing it', (_kind, caption) => {
		const answer = textPart('Most of it came from EMEA.');
		const grouped = groupToolCalls([readPart, caption, chartPart, readPart, answer], 'focused');
		const captionText = textPart((caption as { text: string }).text);

		expect(grouped).toEqual([
			{ type: 'work-fold', parts: [readPart, readPart], endsWithWork: false },
			captionText,
			chartPart,
			answer,
		]);
	});

	it('marks the fold as still working when work follows the last visible chart', () => {
		const runningQuery = createToolPart({
			type: 'tool-execute_sql',
			toolName: 'execute_sql',
			toolCallId: 'query-2',
			state: 'input-available',
		}) as UIMessagePart;
		const grouped = groupToolCalls([readPart, chartPart, runningQuery], 'focused');

		expect(grouped).toEqual([
			{ type: 'work-fold', parts: [readPart, runningQuery], endsWithWork: true },
			chartPart,
		]);
	});

	it('starts a new fold after a steer', () => {
		const steer = { type: 'data-steer', data: { text: 'Only 2025' } } as UIMessagePart;
		const grouped = groupToolCalls([readPart, steer, readPart, textPart('Done.')], 'focused');

		expect(grouped.map((part) => part.type)).toEqual(['work-fold', 'data-steer', 'work-fold', 'text']);
	});

	const created = createStoryPart('call-1');
	const checked = createStoryPart('call-2', { input: { action: 'check', id: 'revenue' } });
	const latestCheck = createStoryPart('call-3', { input: { action: 'check', id: 'revenue' } });
	const query = createQueryPart('query-1');

	it.each([
		['a superseded story action', [readPart, created, latestCheck], [readPart, created]],
		[
			'superseded story actions with their queries',
			[readPart, created, query, checked, latestCheck],
			[readPart, created, query, checked],
		],
	])('folds %s and keeps the latest story card visible', (_kind, parts, folded) => {
		expect(groupToolCalls(parts, 'focused')).toEqual([
			{ type: 'work-fold', parts: folded, endsWithWork: false },
			latestCheck,
		]);
	});

	it('folds the work the same way when the user shows nothing of it', () => {
		const parts = [readPart, textPart('Here is revenue by month:'), chartPart, readPart, textPart('Done.')];

		expect(groupToolCalls(parts, 'hidden')).toEqual(groupToolCalls(parts, 'focused'));
	});
});

describe('isOnboardingContextRequestMessage', () => {
	it('recognizes only internal onboarding context requests', () => {
		const message = {
			role: 'user',
			parts: [{ type: 'text', text: `${ONBOARDING_CONTEXT_REQUEST_PREFIX} jobId=test` }],
		} as UIMessage;

		expect(isOnboardingContextRequestMessage(message)).toBe(true);
		expect(isOnboardingContextRequestMessage({ ...message, role: 'assistant' })).toBe(false);
	});
});

describe('parseChatAllowanceExhaustedError', () => {
	it.each([
		['EXAMPLE_CHAT_ALLOWANCE_EXHAUSTED', 'example'],
		['ONBOARDING_CHAT_ALLOWANCE_EXHAUSTED', 'onboarding'],
	] as const)('maps %s to %s', (code, scope) => {
		const error = new Error(JSON.stringify({ error: 'Allowance exhausted', code }));

		expect(parseChatAllowanceExhaustedError(error)).toBe(scope);
	});
});

describe('usesChatAllowance', () => {
	it.each([
		[false, 'default', true],
		[true, 'default', false],
		[true, 'example', true],
		[true, 'onboarding', true],
	] as const)('hasProject=%s mode=%s uses the allowance: %s', (hasProject, mode, expected) => {
		expect(usesChatAllowance(hasProject, mode)).toBe(expected);
	});
});

describe('parseManagedCreditsError', () => {
	it('returns the exact balance required by the rejected request', () => {
		const error = new Error(
			JSON.stringify({
				error: 'Managed credits exhausted',
				code: 'MANAGED_CREDITS_EXHAUSTED',
				requiredBalanceMicroUsd: 42_000,
			}),
		);

		expect(parseManagedCreditsError(error)).toEqual({
			message: 'Managed credits exhausted',
			requiredBalanceMicroUsd: 42_000,
		});
	});

	it('rejects a managed-credit payload without a positive integer requirement', () => {
		const error = new Error(
			JSON.stringify({
				error: 'Managed credits exhausted',
				code: 'MANAGED_CREDITS_EXHAUSTED',
				requiredBalanceMicroUsd: 0,
			}),
		);

		expect(parseManagedCreditsError(error)).toBeNull();
	});
});

describe('hasManagedCreditsForRequest', () => {
	it('requires the balance to reach the rejected request requirement', () => {
		expect(hasManagedCreditsForRequest(1, 42_000)).toBe(false);
		expect(hasManagedCreditsForRequest(41_999, 42_000)).toBe(false);
		expect(hasManagedCreditsForRequest(42_000, 42_000)).toBe(true);
	});
});
