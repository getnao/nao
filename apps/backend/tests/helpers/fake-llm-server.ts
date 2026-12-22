import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import yaml from 'js-yaml';
import { z } from 'zod/v4';

export const RECORDINGS_DIR = fileURLToPath(new URL('../e2e/recordings', import.meta.url));

export interface ChatCompletionRequest {
	model: string;
	stream?: boolean;
	messages: ChatCompletionMessage[];
	tools?: { type: 'function'; function: { name: string } }[];
}

export interface ChatCompletionMessage {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content?: string | { type: string; text?: string }[] | null;
	tool_call_id?: string;
	tool_calls?: { id: string; function: { name: string; arguments: string } }[];
}

/** The provider stopped the turn at the output token limit. */
const cutOffSchema = z.boolean().optional();

const toolCallSchema = z.strictObject({ tool: z.string(), input: z.record(z.string(), z.unknown()) });

const turnSchema = z.union([
	z.strictObject({ text: z.string(), cut_off: cutOffSchema }),
	z.strictObject({ thinking: z.string(), cut_off: cutOffSchema }),
	toolCallSchema.extend({ cut_off: cutOffSchema }),
	z.strictObject({ tools: z.array(toolCallSchema).min(1), cut_off: cutOffSchema }),
	z.strictObject({ error: z.number().int() }),
]);

const recordingSchema = z.strictObject({
	description: z.string(),
	messages: z.array(z.strictObject({ user: z.string().min(1), turns: z.array(turnSchema).min(1) })).min(1),
});

export type Turn = z.infer<typeof turnSchema>;

export interface RecordedMessage {
	recording: string;
	user: string;
	turns: Turn[];
}

export interface FakeLlmServer {
	baseUrl: string;
	/** The agent requests received so far: the ones whose tools include `execute_sql`. */
	agentRequests: ChatCompletionRequest[];
	/** Holds the agent's next answers until `release`, so a test can act while the agent is still running. */
	hold(): HeldAnswer;
	/** Lets any held answer go, so a test that failed before its `release` does not stall the next ones. */
	releaseHold(): void;
	close(): Promise<void>;
}

export interface HeldAnswer {
	/** Resolves once an agent request is waiting on the hold. */
	reached: Promise<void>;
	release(): void;
}

interface Hold {
	markReached(): void;
	released: Promise<void>;
	release(): void;
}

/**
 * An OpenAI-compatible Chat Completions endpoint that plays the recordings of `tests/e2e/recordings`. The latest user
 * message found in a recording picks the recorded message, and the assistant steps since then pick its turn, so the server
 * keeps no state and picks up edited recordings. Background requests (titles, memory, follow-ups) carry no agent tools and get a fixed answer.
 */
export async function startFakeLlmServer(options: { port?: number } = {}): Promise<FakeLlmServer> {
	loadRecordings();
	const agentRequests: ChatCompletionRequest[] = [];
	let activeHold: Hold | undefined;

	function hold(): HeldAnswer {
		releaseHold();
		const reached = Promise.withResolvers<void>();
		const released = Promise.withResolvers<void>();
		const newHold = { markReached: reached.resolve, released: released.promise, release: released.resolve };
		activeHold = newHold;
		return {
			reached: reached.promise,
			release: () => {
				if (activeHold === newHold) {
					activeHold = undefined;
				}
				newHold.release();
			},
		};
	}

	function releaseHold(): void {
		activeHold?.release();
		activeHold = undefined;
	}

	const server = http.createServer(async (request, response) => {
		if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(JSON.stringify({ object: 'list', data: [] }));
			return;
		}
		const body = JSON.parse(await readBody(request)) as ChatCompletionRequest;
		if (!isAgentRequest(body)) {
			return respond(response, body, { text: BACKGROUND_REPLY });
		}
		agentRequests.push(body);
		const currentHold = activeHold;
		if (currentHold) {
			currentHold.markReached();
			await currentHold.released;
		}
		try {
			respond(response, body, nextTurn(loadRecordings(), body));
		} catch (error) {
			respond(response, body, { text: error instanceof Error ? error.message : String(error) });
		}
	});

	await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;

	return {
		baseUrl: `http://127.0.0.1:${port}/v1`,
		agentRequests,
		hold,
		releaseHold,
		close: () => new Promise((resolve) => server.close(() => resolve())),
	};
}

export function loadRecordings(directory = RECORDINGS_DIR): RecordedMessage[] {
	const recordedMessages: RecordedMessage[] = [];
	for (const file of fs.readdirSync(directory).filter((name) => name.endsWith('.yaml'))) {
		const recording = path.basename(file, '.yaml');
		const parsed = recordingSchema.safeParse(yaml.load(fs.readFileSync(path.join(directory, file), 'utf8')));
		if (!parsed.success) {
			throw new Error(`Recording ${file} is invalid: ${z.prettifyError(parsed.error)}`);
		}
		for (const message of parsed.data.messages) {
			const duplicate = recordedMessages.find((recorded) => recorded.user === message.user);
			if (duplicate) {
				throw new Error(`"${message.user}" is recorded in both ${duplicate.recording} and ${recording}`);
			}
			recordedMessages.push({ recording, ...message });
		}
	}
	return recordedMessages;
}

/** The outputs the agent's tool returned for each call of `toolName`, in call order, as the model reads them. */
export function readToolResults(request: ChatCompletionRequest, toolName: string): string[] {
	const callIds = request.messages
		.flatMap((message) => message.tool_calls ?? [])
		.filter((toolCall) => toolCall.function.name === toolName)
		.map((toolCall) => toolCall.id);
	return callIds.flatMap((callId) =>
		request.messages
			.filter((message) => message.role === 'tool' && message.tool_call_id === callId)
			.map(messageText),
	);
}

const BACKGROUND_REPLY = 'E2E background answer';

function nextTurn(recordedMessages: RecordedMessage[], request: ChatCompletionRequest): Turn {
	const questionIndex = request.messages.findLastIndex(
		(message) => message.role === 'user' && findRecorded(recordedMessages, message),
	);
	const recorded = findRecorded(recordedMessages, request.messages[questionIndex]);
	if (!recorded) {
		return { text: `No recording matches this message. Add one in ${RECORDINGS_DIR}.` };
	}
	const step = countTurns(request.messages.slice(questionIndex + 1));
	const turn = recorded.turns[step];
	if (!turn) {
		return { text: `The recording ${recorded.recording} has no turn ${step + 1} for "${recorded.user}".` };
	}
	return 'tool' in turn || 'tools' in turn ? fillPlaceholders(turn, request) : turn;
}

function findRecorded(
	recordedMessages: RecordedMessage[],
	message: ChatCompletionMessage | undefined,
): RecordedMessage | undefined {
	const text = messageText(message);
	return recordedMessages
		.filter((candidate) => text.includes(candidate.user))
		.sort((left, right) => right.user.length - left.user.length)[0];
}

/** The turns played since the question: each reply, and each request to go on after a turn that left no reply. */
function countTurns(messages: ChatCompletionMessage[]): number {
	return messages.filter(
		(message, index) =>
			message.role === 'assistant' || (message.role === 'user' && messages[index - 1]?.role !== 'assistant'),
	).length;
}

/** Replaces `{{ last_query_id }}` with the id of the latest query result the model received. */
function fillPlaceholders(turn: Turn, request: ChatCompletionRequest): Turn {
	const serialized = JSON.stringify(turn);
	if (!serialized.includes('{{ last_query_id }}')) {
		return turn;
	}
	const queryId = readToolResults(request, 'execute_sql')
		.map((result) => /query_[a-z0-9]+/.exec(result)?.[0])
		.findLast(Boolean);
	if (!queryId) {
		throw new Error('A recorded turn uses {{ last_query_id }} before any query returned');
	}
	return JSON.parse(serialized.replaceAll('{{ last_query_id }}', queryId)) as Turn;
}

function messageText(message: ChatCompletionMessage | undefined): string {
	if (typeof message?.content === 'string') {
		return message.content;
	}
	return (message?.content ?? []).map((part) => part.text ?? '').join('');
}

function isAgentRequest(body: ChatCompletionRequest): boolean {
	return body.tools?.some((tool) => tool.function.name === 'execute_sql') ?? false;
}

function respond(response: http.ServerResponse, request: ChatCompletionRequest, turn: Turn): void {
	if ('error' in turn) {
		response.writeHead(turn.error, { 'content-type': 'application/json' });
		response.end(JSON.stringify({ error: { message: 'Recorded failure', type: 'server_error' } }));
		return;
	}
	const message = messageOf(turn);
	const finishReason = 'cut_off' in turn && turn.cut_off ? 'length' : message.tool_calls ? 'tool_calls' : 'stop';
	if (!request.stream) {
		response.writeHead(200, { 'content-type': 'application/json' });
		response.end(JSON.stringify(completion(request.model, 'chat.completion', { message }, finishReason)));
		return;
	}
	const delta = {
		...message,
		...(message.tool_calls && {
			tool_calls: message.tool_calls.map((toolCall, index) => ({ index, ...toolCall })),
		}),
	};
	response.writeHead(200, { 'content-type': 'text/event-stream' });
	response.write(`data: ${JSON.stringify(completion(request.model, 'chat.completion.chunk', { delta }, null))}\n\n`);
	response.write(
		`data: ${JSON.stringify(completion(request.model, 'chat.completion.chunk', { delta: {} }, finishReason))}\n\n`,
	);
	response.end('data: [DONE]\n\n');
}

function messageOf(turn: Exclude<Turn, { error: number }>): AssistantReply {
	if ('text' in turn) {
		return { role: 'assistant', content: turn.text };
	}
	if ('thinking' in turn) {
		return { role: 'assistant', content: null, reasoning_content: turn.thinking };
	}
	const toolCalls = ('tools' in turn ? turn.tools : [turn]).map(toolCallOf);
	if (turn.cut_off) {
		const cutOffCall = toolCalls.at(-1)!.function;
		cutOffCall.arguments = cutOffCall.arguments.slice(0, -CUT_OFF_CHARACTERS);
	}
	return { role: 'assistant', content: null, tool_calls: toolCalls };
}

function completion(model: string, object: string, content: object, finishReason: string | null) {
	return {
		id: 'chatcmpl-e2e',
		object,
		created: 0,
		model,
		choices: [{ index: 0, ...content, finish_reason: finishReason }],
		usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
	};
}

interface AssistantReply {
	role: 'assistant';
	content: string | null;
	reasoning_content?: string;
	tool_calls?: ReturnType<typeof toolCallOf>[];
}

/** Enough to cut the last string of the arguments, and not only the brackets that close them. */
const CUT_OFF_CHARACTERS = 10;

let toolCallCount = 0;

function toolCallOf(turn: { tool: string; input: unknown }) {
	toolCallCount += 1;
	return {
		id: `call_e2e_${toolCallCount}`,
		type: 'function',
		function: { name: turn.tool, arguments: JSON.stringify(turn.input) },
	};
}

function readBody(request: http.IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		request.on('data', (chunk: Buffer) => chunks.push(chunk));
		request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		request.on('error', reject);
	});
}
