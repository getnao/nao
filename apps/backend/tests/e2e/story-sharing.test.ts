import { beforeAll, describe, expect, it } from 'vitest';

import { useE2eBrowser } from '../helpers/e2e-browser';
import { type E2eClient, useE2eStack } from '../helpers/e2e-server';
import { findLink } from '../helpers/fake-smtp-server';

const stack = useE2eStack({ mail: true, license: true });
const browser = useE2eBrowser();
const admin = { email: 'admin@e2e.test', password: 'admin-password-1234', name: 'Admin' };
const GUEST_EMAIL = 'client@outside.test';

let adminClient: E2eClient;

beforeAll(async () => {
	adminClient = stack.client();
	expect((await adminClient.signUp(admin)).status).toBe(200);
	const group = await adminClient.mutate<{ id: string }>('userGroup.create', {
		name: 'Guest sharing',
		featureGrants: ['storyGuestSharing'],
	});
	await adminClient.mutate('userGroup.setMembership', {
		groupId: group.id,
		userId: await adminClient.userId(),
		isMember: true,
	});
});

describe('guest sharing', () => {
	it('opens a story shared with an outside email once the guest enters the code emailed to them', async () => {
		const storyId = await createStory('Make a story of the orders per status');
		const invite = stack.mail.nextEmail(GUEST_EMAIL, 'shared "Orders per status" with you');
		await adminClient.mutate('storyShare.saveShareSettings', {
			storyId,
			visibility: 'specific',
			guests: [GUEST_EMAIL],
		});

		const { page } = browser;
		await page.goto(findLink(await invite, '/shared-story/'));
		const codeEmail = stack.mail.nextEmail(GUEST_EMAIL, 'Your verification code is');
		await page.locator('button::-p-text(Email me a code)').click();
		const code = (await codeEmail).subject.match(/\d{6}/)?.[0] ?? '';
		await page.locator('input[aria-label="One-time code"]').fill(code);
		await page.locator('button[type=submit]::-p-text(Continue)').click();

		await page.waitForSelector('::-p-text(Most orders are completed.)');
	});
});

async function createStory(question: string): Promise<string> {
	const { chatId } = await adminClient.ask({ text: question });
	const [story] = await adminClient.query<{ storySlug: string }[]>('story.listStories', { chatId });
	const { storyId } = await adminClient.query<{ storyId: string }>('story.getIdByChatAndSlug', {
		chatId,
		storySlug: story.storySlug,
	});
	return storyId;
}
