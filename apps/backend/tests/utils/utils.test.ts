import { randomUUID } from 'node:crypto';

import type { LanguageModelUsage } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { UIMessage, UIMessagePart } from '../../src/types/chat';
import {
	excludeFailedRequests,
	MALFORMED_TOOL_INPUT_ERROR_TEXT,
	recoverMalformedToolInputs,
	settleInterruptedToolParts,
	sumReportedUsages,
	sumTokenUsages,
} from '../../src/utils/ai';
import { ManagedCreditsExhaustedError } from '../../src/utils/error';
import {
	buildUsernameAllowlist,
	formatErrorMessageForUI,
	getProcessEnvSourcedVarNames,
	regexPassword,
	replaceEnvVars,
	truncateMiddle,
} from '../../src/utils/utils';

describe('regexPassword', () => {
	it.each(['Password1.', 'Password1!', 'Password1_', 'Password1,', 'Password1/', 'Password1~'])(
		'accepts %s as containing a special character',
		(password) => {
			expect(regexPassword.test(password)).toBe(true);
		},
	);

	it.each(['Password1', 'Password1 ', 'password1.', 'PASSWORD1.', 'Password.', 'Pass1.'])(
		'rejects %s',
		(password) => {
			expect(regexPassword.test(password)).toBe(false);
		},
	);
});

describe('buildUsernameAllowlist', () => {
	it('returns an empty set when unset', () => {
		expect(buildUsernameAllowlist(undefined).size).toBe(0);
	});

	it('normalizes entries to lowercase so matching is case-insensitive', () => {
		const allowlist = buildUsernameAllowlist('Alice, BOB , charlie');
		expect(allowlist.has('alice')).toBe(true);
		expect(allowlist.has('Alice')).toBe(false);
		expect(allowlist.has('bob')).toBe(true);
		expect(allowlist.has('charlie')).toBe(true);
	});

	it('drops empty entries produced by stray commas', () => {
		const allowlist = buildUsernameAllowlist('alice,, ,bob');
		expect(allowlist.size).toBe(2);
	});
});

describe('formatErrorMessageForUI', () => {
	it('returns the message from a normal Error', () => {
		const reason = 'Query blocked because main.customers.last_name is an excluded column.';
		expect(formatErrorMessageForUI(new Error(reason))).toBe(reason);
	});

	it('preserves the managed-credit code for streamed errors', () => {
		const error = new ManagedCreditsExhaustedError(42_000);
		expect(JSON.parse(formatErrorMessageForUI(error))).toEqual({
			error: error.message,
			code: 'MANAGED_CREDITS_EXHAUSTED',
			requiredBalanceMicroUsd: 42_000,
		});
	});

	it('replaces provider payload validation errors with a concise message', () => {
		const requestId = randomUUID();
		const error = Object.assign(new Error('Zod invalid_union details'), {
			name: 'AI_TypeValidationError',
			value: {
				error: {
					message: `Internal provider details. Please include the request ID ${requestId} in your email.`,
					code: '500',
				},
			},
		});

		const message = formatErrorMessageForUI(error);

		expect(JSON.parse(message)).toEqual({
			error: {
				message: 'The model provider returned an error (500). Please retry.',
				requestId,
			},
		});
		expect(message).not.toContain('Internal provider details');
		expect(message).not.toContain('invalid_union');
	});

	it('replaces other validation errors with a concise message', () => {
		const error = Object.assign(new Error('Zod invalid_union details'), {
			name: 'AI_TypeValidationError',
			value: { unexpected: true },
		});

		expect(formatErrorMessageForUI(error)).toBe('The model provider returned an error. Please retry.');
	});

	it.each([undefined, null, '', 'raw error', {}, new Error(''), new Error('   ')])(
		'returns a generic message for unknown or empty values',
		(error) => {
			expect(formatErrorMessageForUI(error)).toBe('An error occurred.');
		},
	);
});

describe('truncateMiddle', () => {
	it.each([
		['returns the string unchanged when shorter than maxLength', 'hello', 10, undefined, 'hello'],
		['truncates the middle of a long string', 'abcdefghij', 7, undefined, 'ab...ij'],
		['slices without ellipsis when maxLength <= ellipsis length', 'abcdef', 3, undefined, 'abc'],
		['uses a custom ellipsis string', 'abcdefghij', 8, '--', 'abc--hij'],
	])('%s', (_name, value, maxLength, ellipsis, expected) => {
		expect(truncateMiddle(value, maxLength, ellipsis)).toBe(expected);
	});

	it('never splits an emoji into a lone surrogate on either side of the cut', () => {
		const headCut = truncateMiddle(`${'x'.repeat(49)}😀${'y'.repeat(100)}`, 103);
		const tailCut = truncateMiddle(`${'x'.repeat(100)}😀${'y'.repeat(49)}`, 103);

		expect(headCut.isWellFormed()).toBe(true);
		expect(tailCut.isWellFormed()).toBe(true);
		expect(headCut).toBe(`${'x'.repeat(49)}...${'y'.repeat(50)}`);
		expect(tailCut).toBe(`${'x'.repeat(50)}...${'y'.repeat(49)}`);
	});

	it('never returns more than maxLength when only the ellipsis fits', () => {
		expect(truncateMiddle('abcdef', 4)).toBe('...');
	});
});

describe('replaceEnvVars', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it('replaces placeholders from extra env before process env', () => {
		vi.stubEnv('DBT_TOKEN', 'from-process');

		expect(replaceEnvVars('${DBT_TOKEN}', { DBT_TOKEN: 'from-project' })).toBe('from-project');
	});

	it('falls back to process env when extra env has no value', () => {
		vi.stubEnv('DBT_TOKEN', 'from-process');

		expect(replaceEnvVars('${DBT_TOKEN}')).toBe('from-process');
	});

	it('keeps the placeholder when process env contains an empty value', () => {
		vi.stubEnv('DBT_TOKEN', '');

		expect(replaceEnvVars('${DBT_TOKEN}')).toBe('${DBT_TOKEN}');
	});

	it('does not fall back to process env when extra env contains an empty value', () => {
		vi.stubEnv('DBT_TOKEN', 'from-process');

		expect(replaceEnvVars('${DBT_TOKEN}', { DBT_TOKEN: '' })).toBe('');
	});

	it('keeps the placeholder when no value exists', () => {
		expect(replaceEnvVars('${MISSING_TOKEN}')).toBe('${MISSING_TOKEN}');
	});
});

describe('getProcessEnvSourcedVarNames', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it('returns names resolved from process env without a project override', () => {
		vi.stubEnv('DB_PASSWORD', 'from-process');
		vi.stubEnv('DBT_TOKEN', 'from-process');

		expect(
			getProcessEnvSourcedVarNames(['DB_PASSWORD', 'DBT_TOKEN', 'MISSING_TOKEN'], { DBT_TOKEN: 'from-project' }),
		).toEqual(['DB_PASSWORD']);
	});

	it('ignores empty process env values', () => {
		vi.stubEnv('DB_PASSWORD', '');

		expect(getProcessEnvSourcedVarNames(['DB_PASSWORD'], {})).toEqual([]);
	});

	it('does not fall back to process env when the project contains an empty override', () => {
		vi.stubEnv('DB_PASSWORD', 'from-process');

		expect(getProcessEnvSourcedVarNames(['DB_PASSWORD'], { DB_PASSWORD: '' })).toEqual([]);
	});
});

describe('settleInterruptedToolParts', () => {
	const textPart = (text: string): UIMessagePart => ({ type: 'text', text });

	const toolPart = (state: 'input-streaming' | 'input-available' | 'output-available' | 'output-error', id = 'c1') =>
		({
			type: 'tool-execute_sql',
			toolCallId: id,
			state,
			input: { query: 'select 1' },
			...(state === 'output-available' ? { output: { rows: [] } } : {}),
			...(state === 'output-error' ? { errorText: 'boom' } : {}),
		}) as unknown as UIMessagePart;

	const message = (role: UIMessage['role'], parts: UIMessagePart[], id = 'm1'): UIMessage =>
		({ id, role, parts }) as UIMessage;

	const asTool = (part: UIMessagePart) => part as unknown as { state: string; input: unknown; errorText?: string };

	it('transitions input-streaming tool parts into output-error with an interrupted message', () => {
		const messages = [message('assistant', [textPart('hi'), toolPart('input-streaming')])];
		const result = settleInterruptedToolParts(messages);
		expect(result).toHaveLength(1);
		expect(result[0].parts[0]).toEqual(textPart('hi'));
		const tool = asTool(result[0].parts[1]);
		expect(tool.state).toBe('output-error');
		expect(tool.errorText).toMatch(/interrupted/i);
		expect(tool.input).toEqual({ query: 'select 1' });
	});

	it('transitions input-available tool parts into output-error', () => {
		const messages = [message('assistant', [toolPart('input-available')])];
		const result = settleInterruptedToolParts(messages);
		const tool = asTool(result[0].parts[0]);
		expect(tool.state).toBe('output-error');
		expect(tool.errorText).toMatch(/interrupted/i);
	});

	it('falls back to an empty input object when the tool part has no input yet', () => {
		const noInputTool = {
			type: 'tool-execute_sql',
			toolCallId: 'c1',
			state: 'input-streaming',
		} as unknown as UIMessagePart;
		const result = settleInterruptedToolParts([message('assistant', [noInputTool])]);
		const tool = asTool(result[0].parts[0]);
		expect(tool.state).toBe('output-error');
		expect(tool.input).toEqual({});
	});

	it('leaves settled tool parts (output-available, output-error, output-denied) untouched', () => {
		const settled: UIMessagePart[] = [
			toolPart('output-available', 'a'),
			toolPart('output-error', 'b'),
			{
				type: 'tool-execute_sql',
				toolCallId: 'c',
				state: 'output-denied',
				input: {},
			} as unknown as UIMessagePart,
		];
		const result = settleInterruptedToolParts([message('assistant', settled)]);
		expect(result[0].parts).toEqual(settled);
	});

	it('keeps the assistant message in place even if it only contained unsettled tools', () => {
		const messages = [
			message('user', [textPart('hello')], 'u1'),
			message('assistant', [toolPart('input-streaming')], 'a1'),
			message('user', [textPart('still there?')], 'u2'),
		];
		const result = settleInterruptedToolParts(messages);
		expect(result.map((m) => m.id)).toEqual(['u1', 'a1', 'u2']);
		expect(asTool(result[1].parts[0]).state).toBe('output-error');
	});

	it('leaves user messages and non-tool parts untouched', () => {
		const reasoning = { type: 'reasoning', text: 'thinking' } as UIMessagePart;
		const messages = [
			message('user', [textPart('hello'), toolPart('input-streaming')], 'u1'),
			message('assistant', [textPart('hi'), reasoning], 'a1'),
		];
		const result = settleInterruptedToolParts(messages);
		expect(result[0].parts).toEqual([textPart('hello'), toolPart('input-streaming')]);
		expect(result[1].parts).toEqual([textPart('hi'), reasoning]);
	});

	it('returns the same message reference when nothing changes', () => {
		const original = message('assistant', [textPart('hi'), toolPart('output-available')]);
		const result = settleInterruptedToolParts([original]);
		expect(result[0]).toBe(original);
	});
});

describe('recoverMalformedToolInputs', () => {
	const truncatedRawInput = '{"id":"sales","action":"create","title":"Sales","code":"# Sales\\n<chart query_id=\\"q1';

	const malformedStoryPart = (overrides: Record<string, unknown> = {}): UIMessagePart =>
		({
			type: 'tool-story',
			toolCallId: 'c1',
			state: 'output-error',
			input: undefined,
			rawInput: truncatedRawInput,
			errorText: `Invalid input for tool story: JSON parsing failed: Text: ${truncatedRawInput}.`,
			...overrides,
		}) as unknown as UIMessagePart;

	const message = (parts: UIMessagePart[], role: UIMessage['role'] = 'assistant'): UIMessage =>
		({ id: 'm1', role, parts }) as UIMessage;

	const asTool = (part: UIMessagePart) =>
		part as unknown as { state: string; input: unknown; rawInput?: unknown; errorText?: string };

	it('recovers the object hidden in the truncated raw input and explains the failure to the model', async () => {
		const [result] = await recoverMalformedToolInputs([message([malformedStoryPart()])]);
		const tool = asTool(result.parts[0]);
		expect(tool.state).toBe('output-error');
		expect(tool.input).toEqual({
			id: 'sales',
			action: 'create',
			title: 'Sales',
			code: '# Sales\n<chart query_id="q1',
		});
		expect(tool.errorText).toMatch(/cut off[\s\S]*tool did not run[\s\S]*make it again/i);
		expect(tool.rawInput).toBe(truncatedRawInput);
	});

	it('recovers a raw string persisted as the input itself', async () => {
		const [result] = await recoverMalformedToolInputs([
			message([malformedStoryPart({ input: '{"id":"sales","act', rawInput: undefined })]),
		]);
		const tool = asTool(result.parts[0]);
		expect(tool.input).toEqual({ id: 'sales' });
		expect(tool.errorText).toBe(MALFORMED_TOOL_INPUT_ERROR_TEXT);
	});

	it('keeps the validation error of complete arguments that failed the schema', async () => {
		const validationError = 'Invalid input for tool story: Type validation failed: "action" is required.';
		const result = await recoverMalformedToolInputs([
			message([malformedStoryPart({ rawInput: { id: 'sales' }, errorText: validationError })]),
			message([malformedStoryPart({ rawInput: '{"id":"sales"}', errorText: validationError })]),
		]);
		for (const recovered of result) {
			const tool = asTool(recovered.parts[0]);
			expect(tool.input).toEqual({ id: 'sales' });
			expect(tool.errorText).toBe(validationError);
		}
	});

	it('replaces a non-object input with an empty object without claiming it was cut off', async () => {
		const validationError = 'Invalid input for tool story: expected object, received array.';
		const [result] = await recoverMalformedToolInputs([
			message([malformedStoryPart({ input: ['sales'], errorText: validationError })]),
		]);
		const tool = asTool(result.parts[0]);
		expect(tool.input).toEqual({});
		expect(tool.errorText).toBe(validationError);
	});

	it('falls back to an empty object when nothing can be recovered', async () => {
		const [result] = await recoverMalformedToolInputs([
			message([malformedStoryPart({ input: null, rawInput: '' })]),
		]);
		expect(asTool(result.parts[0]).input).toEqual({});
	});

	it('leaves failed tool calls whose input is an object untouched', async () => {
		const original = message([
			malformedStoryPart({ input: { id: 'sales' }, errorText: 'Story "sales" already exists.' }),
		]);
		const [result] = await recoverMalformedToolInputs([original]);
		expect(result).toBe(original);
	});

	it('leaves successful tool calls and user messages untouched', async () => {
		const successful = message([malformedStoryPart({ state: 'output-available', output: { success: true } })]);
		const user = message([malformedStoryPart()], 'user');
		const result = await recoverMalformedToolInputs([successful, user]);
		expect(result[0]).toBe(successful);
		expect(result[1]).toBe(user);
	});
});

describe('excludeFailedRequests', () => {
	const imageMessage: UIMessage = {
		id: 'image',
		role: 'user',
		parts: [
			{ type: 'text', text: 'whats this' },
			{ type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AAAA' },
		],
		failedRequestError: 'No endpoints found that support image input',
	};
	const nextMessage: UIMessage = { id: 'next', role: 'user', parts: [{ type: 'text', text: 'hey' }] };

	it('replaces an earlier failed message with a note naming the error', () => {
		const [excluded, next] = excludeFailedRequests([imageMessage, nextMessage]);

		expect(excluded.parts).toEqual([
			{
				type: 'text',
				text: expect.stringContaining('failed with: "No endpoints found that support image input"'),
			},
		]);
		expect(next).toBe(nextMessage);
	});

	it('keeps the message being answered', () => {
		expect(excludeFailedRequests([nextMessage, imageMessage])[1]).toBe(imageMessage);
	});
});

describe('sumTokenUsages', () => {
	it('adds each count, and leaves the ones no usage reports undefined', () => {
		const usage = {
			inputTotalTokens: 100,
			inputNoCacheTokens: 40,
			inputCacheReadTokens: 60,
			inputCacheWriteTokens: undefined,
			outputTotalTokens: 30,
			outputTextTokens: 30,
			outputReasoningTokens: undefined,
			totalTokens: 130,
		};

		expect(sumTokenUsages([usage, { ...usage, outputReasoningTokens: 5 }])).toEqual({
			inputTotalTokens: 200,
			inputNoCacheTokens: 80,
			inputCacheReadTokens: 120,
			inputCacheWriteTokens: undefined,
			outputTotalTokens: 60,
			outputTextTokens: 60,
			outputReasoningTokens: 5,
			totalTokens: 260,
		});
	});
});

describe('sumReportedUsages', () => {
	const usage: LanguageModelUsage = {
		inputTokens: 100,
		inputTokenDetails: { noCacheTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
		outputTokens: 30,
		outputTokenDetails: { textTokens: 30, reasoningTokens: 0 },
		totalTokens: 130,
	};
	const failed = () => Promise.reject(new Error('No output generated.'));

	it('keeps the usage of the runs that finished when a later one fails', async () => {
		expect(await sumReportedUsages([Promise.resolve(usage), Promise.resolve(usage), failed()])).toMatchObject({
			outputTotalTokens: 60,
			totalTokens: 260,
		});
	});

	it('is undefined when no run reported a usage', async () => {
		expect(await sumReportedUsages([failed()])).toBeUndefined();
	});
});
