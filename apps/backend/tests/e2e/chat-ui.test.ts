import type { Page } from 'puppeteer-core';
import { beforeAll, describe, expect, it } from 'vitest';

import {
	sendChatMessage,
	signInThroughLoginPage,
	submitAuthForm,
	useE2eBrowser,
	waitForChatPath,
	waitForPath,
} from '../helpers/e2e-browser';
import { type E2eClient, type E2eMember, useE2eStack } from '../helpers/e2e-server';

const stack = useE2eStack();
const browser = useE2eBrowser();
const owner = { email: 'owner@e2e.test', password: 'owner-password-1234', name: 'Owner' };
const GENERATED_TITLE = 'E2E background answer';
const PHONE_VIEWPORT = { width: 390, height: 480 };

let ownerClient: E2eClient;
let member: E2eMember;
let viewer: E2eMember;
let outsider: E2eMember;

beforeAll(async () => {
	ownerClient = stack.client();
	expect((await ownerClient.signUp(owner)).status).toBe(200);
	member = await ownerClient.addMember('member@e2e.test');
	viewer = await ownerClient.addMember('viewer@e2e.test', 'viewer');
	outsider = await ownerClient.addMember('outsider@e2e.test');
});

it('signs in, charts the answer to a question, and shows it again after a reload', async () => {
	const { page } = browser;
	await signInThroughLoginPage(page, stack.server.baseUrl, owner);

	await sendChatMessage(page, 'How many orders per status?');
	await page.waitForSelector('::-p-text(Most orders are completed.)');

	expect(await readBarChart(page)).toEqual(ORDERS_BY_STATUS_CHART);
	expect(page.url()).toMatch(/\/[0-9a-f-]{36}$/);

	await page.locator('.prompt-input').click();
	await page.keyboard.type('@orders');
	await page.waitForFunction(() =>
		document.querySelector('body > .prompt-container > .mention-menu')?.textContent?.includes('orders'),
	);
	await page.keyboard.press('Enter');
	await page.waitForSelector('.prompt-input [data-mention="orders"]');
	await page.keyboard.type('by payment method');

	await page.reload();
	await page.waitForSelector('::-p-text(Most orders are completed.)');
	expect(await readBarChart(page)).toEqual(ORDERS_BY_STATUS_CHART);
	await page.waitForSelector('.prompt-input [data-mention="orders"]');
	await page.waitForFunction(() =>
		document.querySelector('.prompt-input')?.textContent?.includes('by payment method'),
	);

	expect(await revealHighlightedSqlQuery(page)).toBe(
		[
			'SELECT',
			'  status,',
			'  count(*) AS orders',
			'FROM',
			'  orders',
			'GROUP BY',
			'  status',
			'ORDER BY',
			'  status',
		].join('\n'),
	);
});

describe('renaming', () => {
	it('renames a chat from its title, and keeps the name in the sidebar and after a reload', async () => {
		const { page } = browser;
		const chatId = await openNewChat(page);

		await page.locator(`input[value="${GENERATED_TITLE}"]`).click();
		await waitForSelectedTitle(page);
		await page.keyboard.type('Orders review');
		await page.keyboard.press('Enter');

		await page.waitForSelector(`a[href="/${chatId}"] ::-p-text(Orders review)`);
		expect(await ownerClient.query('chat.get', { chatId })).toMatchObject({ title: 'Orders review' });
		await page.reload();
		await page.waitForSelector('input[value="Orders review"]');
	});

	it('renames a chat from its menu in the sidebar', async () => {
		const { page } = browser;
		const chatId = await openNewChat(page);

		await page.locator(`a[href="/${chatId}"]`).hover();
		await page.locator(`a[href="/${chatId}"] button`).click();
		await page.locator('[role="menuitem"]::-p-text(Rename)').click();
		await waitForSelectedTitle(page);
		await page.keyboard.type('Status breakdown');
		await page.keyboard.press('Enter');

		await page.waitForSelector('input[value="Status breakdown"]');
		await expect.poll(() => ownerClient.query('chat.get', { chatId })).toMatchObject({ title: 'Status breakdown' });
	});
});

describe('sharing', () => {
	it('shares a chat with the project: a member continues it as their own, a viewer only reads it', async () => {
		const { page } = browser;
		const chatId = await openNewChat(page);

		const link = await shareOpenChat(page);

		const memberPage = await openAs(member, link);
		await memberPage.waitForSelector(`h1::-p-text(${GENERATED_TITLE})`);
		await memberPage.waitForSelector('::-p-text(by Owner)');
		await memberPage.locator('button::-p-text(Continue chat)').click();
		await memberPage.waitForFunction(
			(sharedChatId) => /^\/[0-9a-f-]{36}$/.test(location.pathname) && !location.pathname.includes(sharedChatId),
			{},
			chatId,
		);
		await memberPage.waitForSelector('::-p-text(Chat thread from)');
		const continuedChatId = new URL(memberPage.url()).pathname.slice(1);
		expect(await member.client.query('chat.get', { chatId: continuedChatId })).toMatchObject({
			messages: [
				{ role: 'user', isForked: true },
				{ role: 'assistant', isForked: true },
			],
		});

		const viewerPage = await openAs(viewer, link);
		await viewerPage.waitForSelector('::-p-text(Private answer.)');
		expect(await viewerPage.$('::-p-text(Continue chat)')).toBeNull();
		expect(await viewerPage.$('[placeholder="Ask a question about this chat"]')).toBeNull();
	});

	it('shares a chat while its first answer is still running', async () => {
		const { page } = browser;
		await signInThroughLoginPage(page, stack.server.baseUrl, owner);
		const held = stack.llm.hold();
		await sendChatMessage(page, 'A private question');
		await held.reached;
		await waitForChatPath(page);

		const link = await shareOpenChat(page);
		held.release();
		await page.waitForSelector('::-p-text(Private answer.)');

		const memberPage = await openAs(member, link);
		await memberPage.waitForSelector('::-p-text(Private answer.)');
	});

	it('keeps a chat shared with specific people from the other members', async () => {
		const { page } = browser;
		await openNewChat(page);

		const link = await shareOpenChat(page, member.email.split('@')[0]);

		const memberPage = await openAs(member, link);
		await memberPage.waitForSelector('::-p-text(Private answer.)');
		const outsiderPage = await openAs(outsider, link);
		await outsiderPage.waitForSelector('::-p-text(Chat not found.)');
	});
});

describe('chat details', () => {
	it('moves its section menu to a right-click made while the menu is open', async () => {
		const { page } = browser;
		await openNewChat(page);
		const chatDetails = await page.$('[aria-label^="Chat details"]');
		const box = await chatDetails?.boundingBox();
		if (!box) {
			throw new Error('Chat details pill did not render');
		}

		const y = box.y + box.height / 2;
		for (const x of [box.x + 8, box.x + box.width - 8]) {
			await page.mouse.click(x, y, { button: 'right' });
			await waitForMenuAt(page, x, y);
		}
	});
});

describe('on a phone', () => {
	it('scrolls the home page down to its stories and keeps the menu on screen', async () => {
		const { page } = browser;
		await ownerClient.ask({ text: 'Make a story of the orders per status' });
		await page.setViewport(PHONE_VIEWPORT);
		await signInThroughLoginPage(page, stack.server.baseUrl, owner);
		const story = await page.waitForSelector('a[href^="/stories/"]');

		await page.mouse.move(PHONE_VIEWPORT.width / 2, PHONE_VIEWPORT.height / 2);
		await page.mouse.wheel({ deltaY: PHONE_VIEWPORT.height });
		await expect.poll(() => story?.isIntersectingViewport({ threshold: 1 })).toBe(true);

		const menuButton = await page.waitForSelector('button[aria-label="Open menu"]');
		expect(await menuButton?.isIntersectingViewport({ threshold: 1 })).toBe(true);
		await menuButton?.click();
		await page.waitForSelector('button[aria-label="New chat"]', { visible: true });
	});
});

async function openNewChat(page: Page): Promise<string> {
	const { chatId } = await ownerClient.ask({ text: 'A private question' });
	await signInThroughLoginPage(page, stack.server.baseUrl, owner);
	await page.goto(`${stack.server.baseUrl}/${chatId}`);
	await page.waitForSelector(`input[value="${GENERATED_TITLE}"]`);
	await page.waitForSelector('[aria-label^="Chat details"]');
	return chatId;
}

async function shareOpenChat(page: Page, ...peopleNames: string[]): Promise<string> {
	await page
		.browserContext()
		.overridePermissions(stack.server.baseUrl, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
	await page.locator('[aria-label="Share Chat"]').click();
	if (peopleNames.length) {
		await page.locator('button[aria-pressed]::-p-text(Specific people)').click();
		for (const name of peopleNames) {
			await page.locator(`[role="checkbox"][aria-label="${name}"]`).click();
		}
	}
	await page.locator('button::-p-text(Share & copy link)').click();
	await page.waitForSelector('::-p-text(Chat shared)');
	return page.evaluate(() => navigator.clipboard.readText());
}

async function waitForSelectedTitle(page: Page): Promise<void> {
	await page.waitForFunction(
		(title) => {
			const input = document.activeElement;
			return (
				input instanceof HTMLInputElement &&
				input.value === title &&
				input.selectionStart === 0 &&
				input.selectionEnd === title.length
			);
		},
		{},
		GENERATED_TITLE,
	);
}

async function waitForMenuAt(page: Page, x: number, y: number): Promise<void> {
	await page.waitForFunction(
		(pointerX, pointerY) => {
			const menu = document.querySelector('[role="menu"][data-state="open"]');
			if (!menu) {
				return false;
			}
			const { left, right, top } = menu.getBoundingClientRect();
			const sideGap = Math.min(Math.abs(left - pointerX), Math.abs(right - pointerX));
			return sideGap <= 4 && Math.abs(top - pointerY) <= 4;
		},
		{ timeout: 5_000 },
		x,
		y,
	);
}

async function openAs(user: E2eMember, link: string): Promise<Page> {
	const page = await browser.newPage();
	await page.goto(link);
	await waitForPath(page, '/login');
	await submitAuthForm(page, { email: user.email, password: user.password });
	await waitForPath(page, new URL(link).pathname);
	return page;
}

const ORDERS_BY_STATUS_CHART = {
	labels: ['Completed', 'Placed', 'Return Pending', 'Returned', 'Shipped'],
	relativeHeights: [1, 0.19, 0.03, 0.06, 0.19],
};

async function readBarChart(page: Page) {
	await page.waitForSelector('.recharts-rectangle');
	return page.evaluate(async () => {
		const readHeights = () =>
			[...document.querySelectorAll<SVGGraphicsElement>('.recharts-bar-rectangle .recharts-rectangle')]
				.sort((left, right) => left.getBBox().x - right.getBBox().x)
				.map((bar) => bar.getBBox().height);
		let heights = readHeights();
		for (let settledFrames = 0; settledFrames < 10; ) {
			await new Promise(requestAnimationFrame);
			const next = readHeights();
			settledFrames = next.join() === heights.join() ? settledFrames + 1 : 0;
			heights = next;
		}
		const labels = [...document.querySelectorAll('.recharts-xAxis [data-nao-part="axis-tick"]')].map((tick) =>
			[...tick.querySelectorAll('tspan')].map((line) => line.textContent).join(' '),
		);
		const tallest = Math.max(...heights);
		return { labels, relativeHeights: heights.map((height) => Math.round((height / tallest) * 100) / 100) };
	});
}

async function revealHighlightedSqlQuery(page: Page): Promise<string> {
	const workRow = await page.$('button[class*="group/work-row"]');
	if (workRow) {
		await workRow.click();
	}
	const sqlHandle = await page.waitForFunction(
		() =>
			[...document.querySelectorAll<HTMLElement>('[data-replay-target-id]')].find((element) =>
				element.textContent?.includes('SQL'),
			) ?? null,
	);
	const sqlElement = sqlHandle.asElement();
	if (!sqlElement) {
		throw new Error('SQL tool call did not render');
	}
	await sqlElement.evaluate((element) => element.scrollIntoView({ block: 'center' }));
	await sqlElement.hover();
	await page.locator('button[title="View query"]').click();
	await page.waitForSelector('pre.sql-query-display span[style*="--shiki-light"]');
	return page.evaluate(
		() => document.querySelector<HTMLElement>('pre.sql-query-display code')?.innerText.trim() ?? '',
	);
}
