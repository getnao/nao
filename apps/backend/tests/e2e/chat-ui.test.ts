import type { Page } from 'puppeteer-core';
import { beforeAll, expect, it } from 'vitest';

import { sendChatMessage, signInThroughLoginPage, useE2eBrowser } from '../helpers/e2e-browser';
import { useE2eStack } from '../helpers/e2e-server';

const stack = useE2eStack();
const browser = useE2eBrowser();
const user = { email: 'viewer@e2e.test', password: 'viewer-password-1234', name: 'Viewer' };

beforeAll(async () => {
	expect((await stack.client().signUp(user)).status).toBe(200);
});

it('signs in, charts the answer to a question, and shows it again after a reload', async () => {
	const { page } = browser;
	await signInThroughLoginPage(page, stack.server.baseUrl, user);

	await sendChatMessage(page, 'How many orders per status?');
	await page.waitForSelector('::-p-text(Most orders are completed.)');

	expect(await readBarChart(page)).toEqual(ORDERS_BY_STATUS_CHART);
	expect(page.url()).toMatch(/\/[0-9a-f-]{36}$/);

	await page.reload();
	await page.waitForSelector('::-p-text(Most orders are completed.)');
	expect(await readBarChart(page)).toEqual(ORDERS_BY_STATUS_CHART);
});

/** The x-axis labels, and each bar's height relative to the tallest, rounded to two decimals. */
const ORDERS_BY_STATUS_CHART = {
	labels: ['Completed', 'Placed', 'Return Pending', 'Returned', 'Shipped'],
	relativeHeights: [1, 0.19, 0.03, 0.06, 0.19],
};

/** Reads the chart once its bars stop moving, as they grow from zero when it renders. */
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
