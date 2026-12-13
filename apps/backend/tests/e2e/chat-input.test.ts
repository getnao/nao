import type { ElementHandle, Page } from 'puppeteer-core';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { sendChatMessage, signInThroughLoginPage, useE2eBrowser } from '../helpers/e2e-browser';
import { type E2eClient, type E2eMember, useE2eStack } from '../helpers/e2e-server';
import { readToolResults } from '../helpers/fake-llm-server';

const SECOND_MODEL_ID = 'e2e-model-2';
const stack = useE2eStack({ extraModelIds: [SECOND_MODEL_ID] });
const browser = useE2eBrowser();
const admin = { email: 'admin@e2e.test', password: 'admin-password-1234', name: 'Admin' };
const MODIFIER_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';
const MENTION_ATTEMPTS = 5;

let adminClient: E2eClient;
let member: E2eMember;

beforeAll(async () => {
	adminClient = stack.client();
	expect((await adminClient.signUp(admin)).status).toBe(200);
	member = await adminClient.addMember('member@e2e.test');
});

beforeEach(async () => {
	await signInThroughLoginPage(browser.page, stack.server.baseUrl, admin);
});

describe('model', () => {
	it('answers with the model picked in the input, and keeps it after a reload', async () => {
		const { page } = browser;
		await page.locator('button[role="combobox"]').click();
		await page.locator(`[role="option"]::-p-text(${SECOND_MODEL_ID})`).click();

		await sendChatMessage(page, 'A private question');
		await page.waitForSelector('::-p-text(Private answer.)');

		expect(lastAgentRequest().model).toBe(SECOND_MODEL_ID);
		await page.reload();
		await page.waitForSelector(`button[role="combobox"]::-p-text(${SECOND_MODEL_ID})`);
	});
});

describe('admin mode', () => {
	it("lets an admin query nao's own usage", async () => {
		const { page } = browser;
		await openPlusMenu(page);
		await page.locator('[role="menuitem"]::-p-text(Admin mode)').click();
		await page.waitForSelector('::-p-text(Admin Mode)');

		await sendChatMessage(page, 'How many messages were sent in nao?');
		await page.waitForSelector('::-p-text(Counted the messages sent in nao.)');

		const request = lastAgentRequest();
		expect(request.tools?.map((tool) => tool.function.name)).not.toContain('grep');
		expect(readToolResults(request, 'execute_sql').join()).toContain('messages');
	});

	it('is not offered to a member', async () => {
		const page = await browser.newPage();
		await signInThroughLoginPage(page, stack.server.baseUrl, member);

		await openPlusMenu(page);

		await page.waitForSelector('[role="menuitem"]::-p-text(Database tables)');
		expect(await page.$('[role="menuitem"]::-p-text(Admin mode)')).toBeNull();
	});
});

describe('story mode', () => {
	it('builds a story from # story mode and opens it next to the chat', async () => {
		const { page } = browser;
		await pickMention(page, '#', 'Story mode');
		await sendChatMessage(page, 'Make a story of the orders per status');
		await page.waitForSelector('::-p-text(The story is ready.)');

		expect(lastUserText()).toContain('[Story mode:');
		await page.locator('button::-p-text(Orders per status)').click();
		await page.waitForSelector('[data-story-content] ::-p-text(Most orders are completed.)');
		await page.waitForFunction(
			() => document.querySelectorAll('[data-story-content] .recharts-bar-rectangle').length === 5,
		);
	});
});

describe('mentions', () => {
	beforeAll(async () => {
		await adminClient.ask({ text: 'Make a story of the orders per status' });
	});

	it.each([
		{
			kind: 'a table',
			typed: '@orders',
			label: 'orders',
			question: 'Describe this table',
			answer: 'This table lists the orders.',
			context: '[Table: jaffle_shop.main.orders]',
		},
		{
			kind: 'a skill',
			typed: '/top',
			label: 'top-customers',
			question: 'Use it on the first quarter',
			answer: 'Top customers of the first quarter.',
			context: '# Top Customers Analysis',
		},
		{
			kind: 'a story',
			typed: '@Orders',
			label: 'Orders per status',
			question: 'Summarize this story',
			answer: 'The story counts orders per status.',
			context: 'Most orders are completed.',
		},
	])('sends $kind picked in the input to the agent', async ({ typed, label, question, answer, context }) => {
		const { page } = browser;
		await pickMention(page, typed, label);
		await sendChatMessage(page, question);
		await page.waitForSelector(`::-p-text(${answer})`);

		await page.waitForSelector(`.mention-pill[data-mention="${label}"]`);
		expect(lastUserText()).toContain(context);
	});
});

describe('queue and steer', () => {
	it('queues a message sent while the agent answers, and sends it once the answer ends', async () => {
		const { page } = browser;
		const held = stack.llm.hold();
		await sendChatMessage(page, 'How many orders per status?');
		await held.reached;

		await sendChatMessage(page, 'A private question');
		await page.waitForSelector('::-p-text(1 queued)');
		held.release();

		await page.waitForSelector('::-p-text(Most orders are completed.)');
		await page.waitForSelector('::-p-text(Private answer.)');
		expect(await page.$('::-p-text(1 queued)')).toBeNull();
	});

	it('steers the running answer with Mod+Enter', async () => {
		const { page } = browser;
		const held = stack.llm.hold();
		await sendChatMessage(page, 'Count the orders, I may steer');
		await held.reached;

		await page.locator('.prompt-input').click();
		await page.keyboard.type('Only count the completed ones');
		await recordResponseText(page, 'chat.steer');
		await page.keyboard.down(MODIFIER_KEY);
		await page.keyboard.press('Enter');
		await page.keyboard.up(MODIFIER_KEY);
		await page.waitForSelector('::-p-text(1 steering)');
		expect(await readRecordedResponseText(page)).toContain('"accepted":true');
		held.release();

		await page.waitForSelector('::-p-text(Steered mid-answer)');
		await page.waitForSelector('::-p-text(67 orders are completed.)');
		expect(await page.$('::-p-text(There are 99 orders.)')).toBeNull();
	});
});

/**
 * Records, in the page, the body of the next response whose URL contains `urlPart`. tRPC aborts its streamed batch
 * once it parsed every result, so the body is read chunk by chunk and kept up to the abort: over CDP, or with
 * `text()`, it is lost at random.
 */
async function recordResponseText(page: Page, urlPart: string): Promise<void> {
	await page.evaluate((part) => {
		const originalFetch = window.fetch;
		const recorded = Promise.withResolvers<string>();
		Object.assign(window, { recordedResponseText: recorded.promise });
		window.fetch = async (...args) => {
			const response = await originalFetch(...args);
			const url = args[0] instanceof Request ? args[0].url : String(args[0]);
			if (url.includes(part) && response.body) {
				window.fetch = originalFetch;
				void readUntilAborted(response.clone().body!).then(recorded.resolve);
			}
			return response;
		};

		async function readUntilAborted(body: ReadableStream<Uint8Array>): Promise<string> {
			const reader = body.getReader();
			const decoder = new TextDecoder();
			let text = '';
			try {
				for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
					text += decoder.decode(chunk.value, { stream: true });
				}
			} catch {
				return text;
			}
			return text;
		}
	}, urlPart);
}

async function readRecordedResponseText(page: Page): Promise<string> {
	return page.evaluate(() => (window as unknown as { recordedResponseText: Promise<string> }).recordedResponseText);
}

function lastAgentRequest() {
	const request = stack.llm.agentRequests.at(-1);
	if (!request) {
		throw new Error('The agent sent no request');
	}
	return request;
}

/** The latest user message the agent received, after the server expanded its mentions. */
function lastUserText(): string {
	return JSON.stringify(lastAgentRequest().messages.findLast((message) => message.role === 'user')?.content);
}

async function openPlusMenu(page: Page): Promise<void> {
	await page.locator('button[aria-label="Add context"]').click();
}

/**
 * The menu lists the options loaded when the trigger is typed, so a trigger typed before the page loaded its tables,
 * skills or stories is typed again.
 */
async function pickMention(page: Page, typed: string, label: string): Promise<void> {
	await page.locator('.prompt-input').click();
	for (let attempt = 1; attempt <= MENTION_ATTEMPTS; attempt++) {
		await page.keyboard.type(typed);
		const item = await findMentionMenuItem(page, label);
		if (item) {
			await item.click();
			return;
		}
		for (let typedCharacters = 0; typedCharacters < typed.length; typedCharacters++) {
			await page.keyboard.press('Backspace');
		}
	}
	throw new Error(`The mention menu never offered "${label}" for "${typed}"`);
}

async function findMentionMenuItem(page: Page, label: string): Promise<ElementHandle<Element> | null> {
	const item = await page
		.waitForFunction(
			(expected) =>
				[...document.querySelectorAll('.mention-menu-item')].find(
					(menuItem) => menuItem.querySelector('.mention-menu-item-label')?.textContent === expected,
				),
			{ timeout: 3_000 },
			label,
		)
		.catch(() => null);
	return (item?.asElement() as ElementHandle<Element> | null | undefined) ?? null;
}
