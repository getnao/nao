import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import type { LlmSelectedModel } from '@nao/shared/types';
import { generateText, type ModelMessage, Output, stepCountIs, tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { hintedTestRunAgent, testRunAgent } from '../../src/agents/profiles/test-run';
import type { AgentProfile } from '../../src/agents/profiles/types';
import type { ProviderModelResult } from '../../src/agents/providers';
import type { AgentManager, AgentRunResult } from '../../src/services/agent';
import {
	countClarifications,
	findSourceQueries,
	TestAgentService,
	UNKNOWN_CLARIFICATION_REPLY,
} from '../../src/services/test-agent.service';
import { buildVerificationMessages } from '../../src/services/test-agent-verification';
import type { UIMessage } from '../../src/types/chat';
import type { QueryResult } from '../../src/types/tools';

const savedChatMessages = vi.hoisted(() => [] as { parts: unknown[]; source?: string }[]);
const promptMessage = vi.hoisted(() => ({
	id: 'prompt',
	role: 'user' as const,
	parts: [{ type: 'text' as const, text: 'Active users?' }],
}));

vi.mock('../../src/queries/chat.queries', async (importOriginal) => ({
	...(await importOriginal<object>()),
	upsertMessage: async (message: { parts: unknown[]; source?: string }) => {
		savedChatMessages.push(message);
		return { messageId: `message-${savedChatMessages.length}` };
	},
	getChatMessages: async () => [promptMessage, ...savedChatMessages],
}));

const queryResults = new Map<string, QueryResult>([
	[
		'query_revenue',
		{
			columns: ['revenue'],
			data: [{ revenue: 42 }],
		},
	],
]);

const signedReasoning = (text: string) => ({
	type: 'reasoning' as const,
	text,
	providerOptions: { bedrock: { signature: `sig-${text}` } },
});

const responseMessages: ModelMessage[] = [
	{
		role: 'assistant',
		content: [
			signedReasoning('Plan the query'),
			{ type: 'text', text: 'Let me query revenue.' },
			{
				type: 'tool-call',
				toolCallId: 'call-1',
				toolName: 'execute_sql',
				input: { sql_query: 'SELECT 42 AS revenue' },
			},
		],
	},
	{
		role: 'tool',
		content: [
			{
				type: 'tool-result',
				toolCallId: 'call-1',
				toolName: 'execute_sql',
				output: { type: 'text', value: 'Query ID: query_revenue\n| revenue |\n| 42 |' },
			},
		],
	},
	{ role: 'assistant', content: [signedReasoning('Summarise'), { type: 'text', text: 'Revenue is 42.' }] },
];

describe('buildVerificationMessages', () => {
	it('replays the agent response as one text turn between the prompt and the verification request', () => {
		const messages = buildVerificationMessages('What is the revenue?', responseMessages, ['revenue'], queryResults);

		expect(messages).toHaveLength(3);
		expect(messages[0]).toEqual({ role: 'user', content: 'What is the revenue?' });
		expect(messages[1]).toEqual({
			role: 'assistant',
			content: [
				'Let me query revenue.',
				'Tool call execute_sql: {"sql_query":"SELECT 42 AS revenue"}',
				'Tool result execute_sql:\nQuery ID: query_revenue\n| revenue |\n| 42 |',
				'Revenue is 42.',
			].join('\n\n'),
		});
		expect(messages[2]).toMatchObject({
			role: 'user',
			content: expect.stringMatching(
				/For context, the messages above include the original user prompt followed by your analysis and answer.*Return exactly these columns, with these names: revenue/s,
			),
		});
	});

	it('renders non-text tool outputs and caps each tool result at 2000 characters', () => {
		const messages = buildVerificationMessages(
			'Q',
			[
				{
					role: 'tool',
					content: [
						{
							type: 'tool-result',
							toolCallId: 'a',
							toolName: 'json_tool',
							output: { type: 'json', value: { n: 1 } },
						},
						{
							type: 'tool-result',
							toolCallId: 'b',
							toolName: 'long_tool',
							output: { type: 'text', value: 'x'.repeat(5000) },
						},
						{
							type: 'tool-result',
							toolCallId: 'c',
							toolName: 'denied_tool',
							output: { type: 'execution-denied' },
						},
					],
				},
			],
			['n'],
			queryResults,
		);

		const transcript = messages[1].content as string;
		expect(transcript).toContain('Tool result json_tool:\n{"n":1}');
		expect(transcript).toContain('Tool result denied_tool:\nexecution-denied');
		const longResult = transcript.split('Tool result long_tool:\n')[1].split('\n\n')[0];
		expect(longResult.length).toBeLessThanOrEqual(2000);
		expect(longResult.length).toBeGreaterThan(1990);
		expect(longResult).toContain('...');
	});

	it('keeps the user replies to clarifying questions, as the answer depends on them', () => {
		const messages = buildVerificationMessages(
			'Active users per day?',
			[
				{ role: 'assistant', content: [{ type: 'text', text: 'Which product?' }] },
				{ role: 'user', content: 'Users of the IDE.' },
				{ role: 'assistant', content: [{ type: 'text', text: 'Here are the IDE users.' }] },
			],
			['users'],
			queryResults,
		);

		expect(messages[1].content).toBe('Which product?\n\nUser reply: Users of the IDE.\n\nHere are the IDE users.');
	});

	it('keeps the assistant turn non-empty when the response holds only reasoning', () => {
		const messages = buildVerificationMessages(
			'Q',
			[{ role: 'assistant', content: [signedReasoning('Only thinking')] }],
			['revenue'],
			queryResults,
		);

		expect(messages[1]).toEqual({ role: 'assistant', content: '[No visible response]' });
	});

	it('sends no thinking block to Bedrock for a model that rejects forced tool use', async () => {
		const sentBodies = await captureBedrockBody(
			buildVerificationMessages('What is the revenue?', responseMessages, ['revenue'], queryResults),
		);
		const body = JSON.stringify(sentBodies[0]);

		expect(body).not.toContain('reasoningContent');
		expect(body).toContain('SELECT 42 AS revenue');
	});
});

describe('TestAgentService.runVerification', () => {
	it('resolves the verification model for the user who ran the test', async () => {
		const service = new CapturingTestAgentService();
		const model = { provider: 'openai' as const, modelId: 'gpt-5-mini' };

		await expect(
			service.runVerification(
				'project-1',
				'user-1',
				'What is the revenue?',
				{ queryResults } as AgentRunResult,
				['revenue'],
				model,
			),
		).rejects.toThrow('stop after model resolution');

		expect(service.resolvedModelRequest).toEqual({
			projectId: 'project-1',
			userId: 'user-1',
			modelSelection: model,
		});
	});
});

describe('TestAgentService.runJudge', () => {
	it('prices a model nao has no prices for at the costs the CLI sends', async () => {
		const service = new JudgingTestAgentService();

		const judged = await service.runJudge(
			'project-1',
			'user-1',
			{ question: 'Q', rule: 'R', responseText: 'A' },
			undefined,
			{ inputNoCache: 2, output: 4 },
		);

		expect(judged).toEqual({ passed: true, reason: 'Fine.', cost: 0.006 });
	});
});

describe('TestAgentService.extractToolCalls', () => {
	it('returns the error of a failed tool call alongside the successful results', async () => {
		const result = await generateText({
			model: queryingModel(['SELECT 1', 'SELECT * FROM missing_table']),
			tools: {
				execute_sql: tool({
					inputSchema: z.object({ sql_query: z.string() }),
					execute: async ({ sql_query }) => {
						if (sql_query.includes('missing_table')) {
							throw new Error('Table "missing_table" does not exist');
						}
						return { rows: 1 };
					},
				}),
			},
			stopWhen: stepCountIs(2),
			prompt: 'go',
		});

		const toolCalls = TestAgentService.extractToolCalls({ steps: result.steps } as unknown as AgentRunResult);

		expect(toolCalls).toEqual([
			{
				toolName: 'execute_sql',
				toolCallId: 'call_1',
				args: { sql_query: 'SELECT 1' },
				result: { rows: 1 },
				error: undefined,
			},
			{
				toolName: 'execute_sql',
				toolCallId: 'call_2',
				args: { sql_query: 'SELECT * FROM missing_table' },
				result: undefined,
				error: 'Table "missing_table" does not exist',
			},
		]);
	});
});

describe('TestAgentService.runTestInChat', () => {
	beforeEach(() => {
		savedChatMessages.length = 0;
	});

	it.each([
		{
			case: 'replies with the hint, then lets the agent answer',
			hint: 'Users of the IDE.',
			turns: ['asks', 'answers'] as const,
			replies: ['Users of the IDE.'],
		},
		{
			case: 'replies "I don\'t know" after the hint, three replies at most',
			hint: 'Users of the IDE.',
			turns: ['asks', 'asks', 'asks', 'asks'] as const,
			replies: ['Users of the IDE.', UNKNOWN_CLARIFICATION_REPLY, UNKNOWN_CLARIFICATION_REPLY],
		},
		{
			case: 'counts every question asked in the same step',
			hint: 'Users of the IDE.',
			turns: ['asks twice', 'answers'] as const,
			replies: ['Users of the IDE.'],
		},
		{
			case: 'does not reply to a question the user never saw',
			hint: 'Users of the IDE.',
			turns: ['asks invalidly'] as const,
			replies: [],
		},
		{ case: 'never replies without a hint', hint: null, turns: ['asks'] as const, replies: [] },
	])('$case', async ({ hint, turns, replies }) => {
		const service = new ConversingTestAgentService(turns.map(agentTurn));

		const result = await service.runTestInChat(
			{ id: 'chat-1', projectId: 'project-1', userId: 'user-1' },
			[promptMessage],
			{ provider: 'openai', modelId: 'gpt-5-mini' },
			{ hint },
		);

		expect(service.turnMessages).toEqual(
			turns.map((_, index) => [promptMessage, ...savedChatMessages.slice(0, index)]),
		);
		expect(savedChatMessages).toEqual(
			replies.map((text) => expect.objectContaining({ parts: [{ type: 'text', text }], source: 'test' })),
		);
		expect(service.profiles).toEqual(turns.map(() => (hint ? hintedTestRunAgent : testRunAgent)));
		expect(result.text).toBe(turns.at(-1) === 'answers' ? 'Done.' : 'Which product?');
		expect([...result.queryResults.keys()]).toEqual(turns.map((_, index) => `query_${index + 1}`));
		expect(result.usage.totalTokens).toBe(10 * turns.length);
		expect(result.responseMessages.filter((message) => message.role === 'user')).toEqual(
			replies.map((content) => ({ role: 'user', content })),
		);
		expect(countClarifications(result)).toBe(
			turns.reduce((count, turn) => count + VALID_QUESTIONS_PER_TURN[turn], 0),
		);
	});
});

type AgentTurnKind = 'asks' | 'asks twice' | 'asks invalidly' | 'answers';

const VALID_QUESTIONS_PER_TURN: Record<AgentTurnKind, number> = {
	asks: 1,
	'asks twice': 2,
	'asks invalidly': 0,
	answers: 0,
};

class ConversingTestAgentService extends TestAgentService {
	profiles: AgentProfile[] = [];
	turnMessages: UIMessage[][] = [];

	constructor(private readonly _turns: ((turnNumber: number) => AgentRunResult)[]) {
		super();
	}

	override async create(...[, , profile]: Parameters<TestAgentService['create']>): Promise<AgentManager> {
		this.profiles.push(profile);
		const turn = this._turns[this.profiles.length - 1](this.profiles.length);
		return {
			stop: () => {},
			streamToCompletion: async (messages: UIMessage[]) => {
				this.turnMessages.push(messages);
				return turn;
			},
		} as unknown as AgentManager;
	}
}

function agentTurn(kind: AgentTurnKind): (turnNumber: number) => AgentRunResult {
	return (turnNumber) => {
		const callCount = kind === 'asks invalidly' ? 1 : VALID_QUESTIONS_PER_TURN[kind];
		const toolCallIds = Array.from({ length: callCount }, (_, index) => `clarification-${turnNumber}-${index}`);
		return {
			text: kind === 'answers' ? 'Done.' : 'Which product?',
			usage: {
				inputTotalTokens: undefined,
				inputNoCacheTokens: undefined,
				inputCacheReadTokens: undefined,
				inputCacheWriteTokens: undefined,
				outputTotalTokens: undefined,
				outputTextTokens: undefined,
				outputReasoningTokens: undefined,
				totalTokens: 10,
			},
			cost: { totalCost: 0.01 },
			finishReason: 'stop',
			durationMs: 5,
			responseMessages: [{ role: 'assistant', content: 'turn' }],
			steps: [
				{
					toolCalls: toolCallIds.map((toolCallId) => ({ toolName: 'clarification', toolCallId, input: {} })),
					toolResults:
						kind === 'asks invalidly'
							? []
							: toolCallIds.map((toolCallId) => ({ toolCallId, output: { success: true } })),
					content: [],
				},
			],
			responseParts: [],
			queryResults: new Map([[`query_${turnNumber}`, { columns: [], data: [] }]]),
		};
	};
}

class CapturingTestAgentService extends TestAgentService {
	resolvedModelRequest?: {
		projectId: string;
		userId?: string;
		modelSelection?: LlmSelectedModel;
	};

	protected override async _getResolvedLlmSelectedModel(
		projectId: string,
		modelSelection?: LlmSelectedModel,
		userId?: string,
	): Promise<LlmSelectedModel> {
		this.resolvedModelRequest = { projectId, userId, modelSelection };
		throw new Error('stop after model resolution');
	}
}

class JudgingTestAgentService extends TestAgentService {
	protected override async _getResolvedLlmSelectedModel(): Promise<LlmSelectedModel> {
		return { provider: 'openai', modelId: 'custom-judge' };
	}

	protected override async _getModelConfig(): Promise<ProviderModelResult> {
		return {
			model: new MockLanguageModelV3({
				doGenerate: async () => ({
					content: [{ type: 'text', text: '{"passed":true,"reason":"Fine."}' }],
					finishReason: { unified: 'stop', raw: 'stop' },
					usage: {
						inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
						outputTokens: { total: 1000, text: 1000, reasoning: 0 },
					},
					warnings: [],
				}),
			}),
			providerOptions: {},
			contextWindow: 1000,
		};
	}
}

/** A model that answers each step with the next `execute_sql` query. */
function queryingModel(queries: string[]) {
	let callIndex = 0;
	return new MockLanguageModelV3({
		doGenerate: async () => {
			callIndex += 1;
			return {
				content: [
					{
						type: 'tool-call',
						toolCallId: `call_${callIndex}`,
						toolName: 'execute_sql',
						input: JSON.stringify({ sql_query: queries[callIndex - 1] }),
					},
				],
				finishReason: { unified: 'tool-calls', raw: 'tool_use' },
				usage: {
					inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
					outputTokens: { total: 1, text: 1, reasoning: 0 },
				},
				warnings: [],
			};
		},
	});
}

async function captureBedrockBody(messages: ModelMessage[]): Promise<unknown[]> {
	const bodies: unknown[] = [];
	const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
		bodies.push(JSON.parse(init?.body as string));
		return Response.json({
			output: { message: { role: 'assistant', content: [{ text: '{"sql":"SELECT 1"}' }] } },
			stopReason: 'end_turn',
			usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
		});
	});
	const model = createAmazonBedrock({ region: 'eu-central-1', apiKey: 'test-key', fetch: fetchMock }).languageModel(
		'eu.anthropic.claude-sonnet-5-5',
	);
	await generateText({
		model,
		output: Output.object({ schema: z.object({ sql: z.string().nullable() }) }),
		messages,
		maxRetries: 0,
	});
	return bodies;
}

describe('findSourceQueries', () => {
	it('keeps the queries whose result tables the verification SQL names, with their SQL', () => {
		const results = new Map<string, QueryResult>([
			['query_1a', { columns: ['month'], data: [], sqlQuery: 'SELECT month FROM orders' }],
			['query_1ab', { columns: ['month'], data: [], sqlQuery: 'SELECT month FROM refunds' }],
			['query_2b', { columns: ['total'], data: [] }],
		]);

		expect(findSourceQueries('SELECT month FROM query_1a JOIN query_2b USING (month)', results)).toEqual([
			{ id: 'query_1a', sql: 'SELECT month FROM orders' },
		]);
	});

	it('does not take a query id for the start of a longer one', () => {
		const results = new Map<string, QueryResult>([
			['query_1a', { columns: ['month'], data: [], sqlQuery: 'SELECT month FROM orders' }],
			['query_1ab', { columns: ['month'], data: [], sqlQuery: 'SELECT month FROM refunds' }],
		]);

		expect(findSourceQueries('SELECT month FROM query_1ab', results)).toEqual([
			{ id: 'query_1ab', sql: 'SELECT month FROM refunds' },
		]);
	});
});
