import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import puppeteer, { type Browser, type BrowserContext, type Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';

import { browserLaunchArgs, findChromePath } from '../../src/utils/headless-browser';
import { APP_DIR } from './e2e-server';

/** Where a failed browser test leaves a screenshot of its page. */
export const E2E_ARTIFACTS_DIR = fileURLToPath(new URL('../../.e2e-artifacts', import.meta.url));

/** `E2E_HEADED=1` shows the Chrome window and slows each action down enough to follow it. */
const IS_HEADED = process.env.E2E_HEADED === '1';
const HEADED_SLOW_MO_MS = 20;
const CHROME_LAUNCH_TIMEOUT_MS = 90_000;

export interface E2eBrowser {
	page: Page;
	/** A page with its own cookies, for a second user in the same test. */
	newPage(): Promise<Page>;
}

/** A headless Chrome on the stack's server, with a fresh signed-out page per test. */
export function useE2eBrowser(): E2eBrowser {
	let chrome: Browser;
	let contexts: BrowserContext[] = [];
	const browser = { newPage: openPage } as E2eBrowser;

	async function openPage(): Promise<Page> {
		const context = await chrome.createBrowserContext();
		contexts.push(context);
		const page = await context.newPage();
		await page.setViewport({ width: 1280, height: 800 });
		return page;
	}

	beforeAll(async () => {
		const frontend = path.join(APP_DIR, 'apps', 'frontend', 'dist', 'index.html');
		if (!fs.existsSync(frontend)) {
			throw new Error(`No built frontend at ${frontend}. Run \`npm run -w @nao/frontend build\` first.`);
		}
		chrome = await puppeteer.launch({
			executablePath: findChromePath(),
			headless: !IS_HEADED,
			slowMo: IS_HEADED ? HEADED_SLOW_MO_MS : 0,
			args: browserLaunchArgs(),
			timeout: CHROME_LAUNCH_TIMEOUT_MS,
		});
	});

	beforeEach(async () => {
		browser.page = await openPage();
	});

	afterEach(async (test) => {
		if (test.task.result?.state === 'fail') {
			fs.mkdirSync(E2E_ARTIFACTS_DIR, { recursive: true });
			const name = test.task.name.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase();
			await browser.page.screenshot({ path: path.join(E2E_ARTIFACTS_DIR, `${name}.png`) });
		}
		await Promise.all(contexts.map((context) => context.close()));
		contexts = [];
	});

	afterAll(async () => {
		await chrome?.close();
	});

	return browser;
}

export async function signInThroughLoginPage(
	page: Page,
	baseUrl: string,
	user: { email: string; password: string },
): Promise<void> {
	await page.goto(`${baseUrl}/login`);
	await submitAuthForm(page, { email: user.email, password: user.password });
	await page.waitForSelector('.prompt-input');
}

export async function submitAuthForm(page: Page, fields: Record<string, string>): Promise<void> {
	for (const [name, value] of Object.entries(fields)) {
		await page.locator(`input[name=${name}]`).fill(value);
	}
	await page.locator('button[type=submit]').click();
}

export async function waitForPath(page: Page, pathname: string): Promise<void> {
	await page.waitForFunction((expected) => window.location.pathname === expected, {}, pathname);
}

export async function waitForChatPath(page: Page): Promise<void> {
	await page.waitForFunction(() => /^\/[0-9a-f-]{36}$/.test(window.location.pathname));
}

export async function sendChatMessage(page: Page, text: string): Promise<void> {
	await page.locator('.prompt-input').click();
	await page.keyboard.type(text);
	await page.keyboard.press('Enter');
}
