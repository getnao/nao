import { beforeAll, expect, it } from 'vitest';

import { TOOL_NOT_RUN_ERROR_TEXT } from '../../src/agents/output-limit';
import { CONTINUE_AFTER_OUTPUT_LIMIT, MALFORMED_TOOL_INPUT_ERROR_TEXT } from '../../src/utils/ai';
import { useE2eStack } from '../helpers/e2e-server';
import { readToolResults } from '../helpers/fake-llm-server';

const stack = useE2eStack();
const user = { email: 'analyst@e2e.test', password: 'analyst-password-1234', name: 'Analyst' };

const ORDERS_BY_STATUS_ROWS = [
	{ status: 'completed', orders: 67 },
	{ status: 'placed', orders: 13 },
	{ status: 'return_pending', orders: 2 },
	{ status: 'returned', orders: 4 },
	{ status: 'shipped', orders: 13 },
];

beforeAll(async () => {
	expect((await stack.client().signUp(user)).status).toBe(200);
});

it('answers with a query on the warehouse and a chart, and keeps the conversation', async () => {
	const client = stack.client();
	await client.signIn(user);

	const answer = await client.ask({ text: 'How many orders per status?' });

	expect(answer.toolOutputs.get('execute_sql')).toMatchObject({ data: ORDERS_BY_STATUS_ROWS, row_count: 5 });
	expect(answer.toolOutputs.get('display_chart')).toMatchObject({ success: true });
	expect(answer.text).toBe('Most orders are completed.');

	const reloaded = stack.client();
	await reloaded.signIn(user);
	const chat = await reloaded.query<{ messages: { role: string; parts: Record<string, unknown>[] }[] }>('chat.get', {
		chatId: answer.chatId,
	});
	expect(chat.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
	expect(chat.messages[1].parts.filter((part) => part.type !== 'step-start')).toEqual([
		expect.objectContaining({
			type: 'tool-execute_sql',
			output: expect.objectContaining({ data: ORDERS_BY_STATUS_ROWS }),
		}),
		expect.objectContaining({ type: 'tool-display_chart', output: expect.objectContaining({ success: true }) }),
		expect.objectContaining({ type: 'text', text: 'Most orders are completed.' }),
	]);
});

it('sends the error of a failed query back to the model, which corrects it', async () => {
	const client = stack.client();
	await client.signIn(user);

	const answer = await client.ask({ text: 'Orders per status, with a typo first?' });

	const [failedQueryResult] = readToolResults(stack.llm.agentRequests.at(-1)!, 'execute_sql');
	expect(failedQueryResult).toContain('statuz');
	expect(answer.toolOutputs.get('execute_sql')).toMatchObject({ data: ORDERS_BY_STATUS_ROWS });
	expect(answer.text).toBe('Fixed the column name.');
});

it('asks the model to go on when its answer is cut off at the output limit', async () => {
	const client = stack.client();
	await client.signIn(user);

	const answer = await client.ask({ text: 'Describe the orders at length' });

	expect(answer.parts.filter((part) => part.type === 'finish')).toEqual([{ type: 'finish', finishReason: 'stop' }]);
	const lastRequest = stack.llm.agentRequests.at(-1)!;
	expect(lastRequest.messages.slice(-2)).toEqual([
		expect.objectContaining({ role: 'assistant', content: 'Most orders are comp' }),
		expect.objectContaining({ role: 'user', content: CONTINUE_AFTER_OUTPUT_LIMIT }),
	]);
	const chat = await client.query<{ messages: { stopReason?: string; parts: { type: string }[] }[] }>('chat.get', {
		chatId: answer.chatId,
	});
	const savedAnswer = chat.messages.at(-1)!;
	expect(savedAnswer.stopReason).toBe('stop');
	expect(savedAnswer.parts.filter((part) => part.type === 'text')).toEqual([
		expect.objectContaining({ text: 'Most orders are completed.' }),
	]);
});

it('tells the model why its tool calls did not run at the output limit, and lets it make them again', async () => {
	const client = stack.client();
	await client.signIn(user);

	const answer = await client.ask({ text: 'Count the orders and the customers' });

	expect(answer.text).toBe('There are 99 orders.');
	expect(readToolResults(stack.llm.agentRequests.at(-1)!, 'execute_sql')).toEqual([
		MALFORMED_TOOL_INPUT_ERROR_TEXT,
		TOOL_NOT_RUN_ERROR_TEXT,
		MALFORMED_TOOL_INPUT_ERROR_TEXT,
		expect.stringContaining('99'),
	]);
	const chat = await client.query<{ messages: { parts: { errorText?: string }[] }[] }>('chat.get', {
		chatId: answer.chatId,
	});
	expect(chat.messages.at(-1)!.parts.flatMap((part) => part.errorText ?? [])).toEqual([
		MALFORMED_TOOL_INPUT_ERROR_TEXT,
		TOOL_NOT_RUN_ERROR_TEXT,
		MALFORMED_TOOL_INPUT_ERROR_TEXT,
	]);
});

it('counts the steps before a cut-off answer when it looks for a stuck loop', async () => {
	const client = stack.client();
	await client.signIn(user);

	const answer = await client.ask({ text: 'Count the orders again and again' });

	expect(answer.text).toBe('Let me check ');
	expect(readToolResults(stack.llm.agentRequests.at(-1)!, 'execute_sql')).toHaveLength(2);
});
