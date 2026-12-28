import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getSharedStoryGuest: vi.fn(),
	replaceSharedStoryGuestChallenge: vi.fn(),
	incrementSharedStoryGuestChallengeAttempts: vi.fn(),
	deleteSharedStoryGuestChallenge: vi.fn(),
	sendEmail: vi.fn(),
	emailEnabled: vi.fn(() => true),
	getStoryById: vi.fn(),
	getLatestVersionByStoryId: vi.fn(),
	getStoryOwnerId: vi.fn(),
	getStoryProjectId: vi.fn(),
	getActiveThemeForStory: vi.fn(),
	getStoryQueryData: vi.fn(),
	getCustomStoryVersion: vi.fn(),
	getStandaloneCustomStoryVersion: vi.fn(),
	getStoredCustomStoryQueryData: vi.fn(),
	getStoredCustomStoryNarrativesByStoryId: vi.fn(),
	getUnattendedCustomStoryStateByStoryId: vi.fn(),
	readStoryChartPluginSources: vi.fn(),
	readStoryMapBoundary: vi.fn(),
	readClassicStoryMapBoundaries: vi.fn(),
	listVersionFiles: vi.fn(),
	getProjectRowSecurity: vi.fn(),
	getProjectColumnSecurity: vi.fn(),
	isProjectDeactivated: vi.fn(async () => false),
	hasUserGroupFeature: vi.fn(async () => true),
	hasFeature: vi.fn(async () => true),
	findStoryPublicLinkTarget: vi.fn(),
	readClassicStoryImages: vi.fn(),
	americanDateFormat: { preset: 'american' },
}));

vi.mock('../../src/queries/shared-story.queries', () => ({
	getSharedStoryGuest: mocks.getSharedStoryGuest,
	replaceSharedStoryGuestChallenge: mocks.replaceSharedStoryGuestChallenge,
	incrementSharedStoryGuestChallengeAttempts: mocks.incrementSharedStoryGuestChallengeAttempts,
	deleteSharedStoryGuestChallenge: mocks.deleteSharedStoryGuestChallenge,
}));
vi.mock('../../src/queries/project.queries', () => ({
	isProjectDeactivated: mocks.isProjectDeactivated,
	getDisplaySettings: vi.fn(async () => ({ dateFormat: mocks.americanDateFormat })),
}));
vi.mock('../../src/queries/user-group.queries', () => ({
	getProjectRowSecurity: mocks.getProjectRowSecurity,
	getProjectColumnSecurity: mocks.getProjectColumnSecurity,
}));
vi.mock('../../src/queries/story.queries', () => ({
	getStoryById: mocks.getStoryById,
	getLatestVersionByStoryId: mocks.getLatestVersionByStoryId,
	getStoryOwnerId: mocks.getStoryOwnerId,
	getStoryProjectId: mocks.getStoryProjectId,
}));
vi.mock('../../src/queries/story-file.queries', () => ({
	listVersionFiles: mocks.listVersionFiles,
}));
vi.mock('../../src/services/email', () => ({
	emailService: { isEnabled: mocks.emailEnabled, sendEmail: mocks.sendEmail },
}));
vi.mock('../../src/services/custom-story', () => ({
	getActiveThemeForStory: mocks.getActiveThemeForStory,
	getCustomStoryVersion: mocks.getCustomStoryVersion,
	getStandaloneCustomStoryVersion: mocks.getStandaloneCustomStoryVersion,
	getStoredCustomStoryQueryData: mocks.getStoredCustomStoryQueryData,
	getStoredCustomStoryNarrativesByStoryId: mocks.getStoredCustomStoryNarrativesByStoryId,
	getStoredCustomStoryQueryDataByStoryId: vi.fn(),
}));
vi.mock('../../src/services/custom-story-state', () => ({
	getUnattendedCustomStoryStateByStoryId: mocks.getUnattendedCustomStoryStateByStoryId,
}));
vi.mock('../../src/services/chart-plugin', () => ({
	readStoryChartPluginSources: mocks.readStoryChartPluginSources,
}));
vi.mock('../../src/services/story-map-boundary', () => ({
	readStoryMapBoundary: mocks.readStoryMapBoundary,
	readClassicStoryMapBoundaries: mocks.readClassicStoryMapBoundaries,
}));
vi.mock('../../src/services/story-image', () => ({
	readClassicStoryImages: mocks.readClassicStoryImages,
	readStoryImagesShownByStory: vi.fn(),
}));
vi.mock('../../src/services/live-story', () => ({
	getStoryQueryData: mocks.getStoryQueryData,
	getStandaloneStoryLiveQueryData: vi.fn(),
}));
vi.mock('../../src/utils/email-builders', () => ({
	buildStoryGuestInviteEmail: vi.fn(async () => ({ subject: 'invite' })),
	buildStoryGuestCodeEmail: vi.fn(async () => ({ subject: 'code' })),
}));
vi.mock('../../src/utils/story-query-data', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/utils/story-query-data')>()),
	backfillMissingQueryDataForSandbox: vi.fn(async () => ({})),
}));
vi.mock('../../src/utils/rate-limiter', () => ({ consumeRateLimit: vi.fn() }));
vi.mock('../../src/services/user-group-context-access.service', () => ({
	hasEffectiveWarehouseRestrictions: vi.fn(async () => false),
}));
vi.mock('../../src/services/user-group-feature-access.service', () => ({
	hasUserGroupFeature: mocks.hasUserGroupFeature,
}));
vi.mock('../../src/services/license.service', () => ({
	hasFeature: mocks.hasFeature,
	LICENSE_FEATURES: { rowLevelSecurity: 'row-level-security' },
}));
vi.mock('../../src/queries/story-public-link.queries', () => ({
	findStoryPublicLinkTarget: mocks.findStoryPublicLinkTarget,
}));

import {
	assertCanInviteStoryGuests,
	assertProjectAllowsStoryGuests,
	canInviteStoryGuests,
	getGuestCustomStoryMapBoundary,
	getGuestCustomStoryNarratives,
	getGuestCustomStoryQueryData,
	getGuestCustomVersion,
	getGuestStoryImages,
	getPublicStoryView,
	getStoryGuestView,
	requestStoryGuestCode,
	requirePublicStoryViewer,
	requireVerifiedStoryGuest,
	sendStoryGuestInvites,
	verifyStoryGuestCode,
} from '../../src/services/story-guest.service';
import { storyGuestCookieName } from '../../src/utils/story-guest-cookie';
import { generateStoryGuestToken } from '../../src/utils/story-guest-token';

const GUEST_ID = '11111111-1111-4111-8111-111111111111';
const INVITER = { id: 'owner-1', projectId: 'project-1' };

describe('story guests', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.emailEnabled.mockReturnValue(true);
		mocks.hasUserGroupFeature.mockResolvedValue(true);
		mocks.getSharedStoryGuest.mockResolvedValue({
			id: GUEST_ID,
			email: 'ada@example.com',
			sharedStoryId: 'share-1',
			storyId: 'story-1',
			projectId: 'project-1',
		});
		mocks.replaceSharedStoryGuestChallenge.mockResolvedValue(true);
		mocks.deleteSharedStoryGuestChallenge.mockResolvedValue(true);
		mocks.sendEmail.mockResolvedValue(undefined);
		mocks.getProjectRowSecurity.mockResolvedValue({ version: 1, tables: [] });
		mocks.getProjectColumnSecurity.mockResolvedValue({ version: 1, tables: [] });
		mocks.isProjectDeactivated.mockResolvedValue(false);
		mocks.hasFeature.mockResolvedValue(true);
		mocks.findStoryPublicLinkTarget.mockResolvedValue({ storyId: 'story-1', projectId: 'project-1' });
	});

	it('does not say whether an unknown guest exists when a code is requested', async () => {
		mocks.getSharedStoryGuest.mockResolvedValue(null);

		await expect(requestStoryGuestCode(GUEST_ID, '1.1.1.1')).resolves.toBeUndefined();
		expect(mocks.sendEmail).not.toHaveBeenCalled();
	});

	it.each([
		['an invited guest', { id: GUEST_ID, email: 'ada@example.com', storyId: 'story-1', projectId: 'project-1' }],
		['an unknown guest', null],
	])('answers the same for %s when email is not set up', async (_label, guest) => {
		mocks.emailEnabled.mockReturnValue(false);
		mocks.getSharedStoryGuest.mockResolvedValue(guest);

		await expect(requestStoryGuestCode(GUEST_ID, '1.1.1.1')).rejects.toMatchObject({
			code: 'PRECONDITION_FAILED',
		});
	});

	it('emails a code when the guest is still invited', async () => {
		await requestStoryGuestCode(GUEST_ID, '1.1.1.1');

		expect(mocks.replaceSharedStoryGuestChallenge).toHaveBeenCalledOnce();
		expect(mocks.sendEmail).toHaveBeenCalledWith('ada@example.com', expect.objectContaining({ subject: 'code' }), {
			throwOnError: true,
		});
	});

	it('sends no new email while the last code is still within its resend wait', async () => {
		mocks.replaceSharedStoryGuestChallenge.mockResolvedValue(false);

		await expect(requestStoryGuestCode(GUEST_ID, '1.1.1.1')).resolves.toBeUndefined();
		expect(mocks.sendEmail).not.toHaveBeenCalled();
	});

	it('sets a cookie after the code matches, and refuses a used or unknown code', async () => {
		const { hashStoryGuestCode } = await import('../../src/utils/story-guest-token');
		const codeHash = hashStoryGuestCode(GUEST_ID, '123456');
		mocks.incrementSharedStoryGuestChallengeAttempts.mockResolvedValue({
			codeHash,
			expiresAt: new Date(Date.now() + 60_000),
			attemptCount: 1,
		});

		const { cookie } = await verifyStoryGuestCode(GUEST_ID, '123456', '1.1.1.1');
		expect(cookie).toContain(storyGuestCookieName(GUEST_ID));
		expect(mocks.deleteSharedStoryGuestChallenge).toHaveBeenCalledWith(GUEST_ID, codeHash);

		await expect(verifyStoryGuestCode(GUEST_ID, '000000', '1.1.1.1')).rejects.toMatchObject({
			code: 'UNAUTHORIZED',
		});
	});

	it.each([
		['another request already used the code', true, false],
		['no code was requested', false, true],
	])('refuses a matching code when %s', async (_label, hasChallenge, consumes) => {
		const { hashStoryGuestCode } = await import('../../src/utils/story-guest-token');
		mocks.incrementSharedStoryGuestChallengeAttempts.mockResolvedValue(
			hasChallenge
				? {
						codeHash: hashStoryGuestCode(GUEST_ID, '123456'),
						expiresAt: new Date(Date.now() + 60_000),
						attemptCount: 1,
					}
				: null,
		);
		mocks.deleteSharedStoryGuestChallenge.mockResolvedValue(consumes);

		await expect(verifyStoryGuestCode(GUEST_ID, '123456', '1.1.1.1')).rejects.toMatchObject({
			code: 'UNAUTHORIZED',
		});
	});

	it('lets a verified guest open the story, without the rows of charts the story no longer shows', async () => {
		const code = '# Board\n<chart query_id="q_kept" chart_type="bar" x_axis_key="x" />';
		mocks.getStoryById.mockResolvedValue({ id: 'story-1', format: 'classic', projectId: 'project-1' });
		mocks.getLatestVersionByStoryId.mockResolvedValue({
			storyId: 'story-1',
			title: 'Board',
			code,
			slug: 'board',
			chatId: 'chat-1',
			isLive: true,
			cacheSchedule: '0 9 * * *',
		});
		mocks.getStoryOwnerId.mockResolvedValue('owner-1');
		mocks.getActiveThemeForStory.mockResolvedValue(null);
		mocks.getStoryQueryData.mockResolvedValue({
			code,
			queryData: { q_kept: { data: [], columns: [] }, q_removed: { data: [{ secret: 1 }], columns: ['secret'] } },
			allowsPersistedFallback: false,
		});
		const salesAreas = { geojson: { type: 'FeatureCollection', features: [] }, joinProperties: ['code'] };
		mocks.readClassicStoryMapBoundaries.mockResolvedValue({ sales_areas: salesAreas });

		const token = generateStoryGuestToken(GUEST_ID);
		const view = await getStoryGuestView(GUEST_ID, { [storyGuestCookieName(GUEST_ID)]: token });
		expect(view).toMatchObject({ verified: true, title: 'Board', dateFormat: { preset: 'american' } });
		expect(view).toHaveProperty('queryData', { q_kept: { data: [], columns: [] } });
		expect(view).toHaveProperty('mapBoundaries', { sales_areas: salesAreas });
		expect(mocks.readClassicStoryMapBoundaries).toHaveBeenCalledWith('story-1', code);
		expect(mocks.getStoryQueryData).toHaveBeenCalledWith(
			'chat-1',
			'board',
			code,
			true,
			'0 9 * * *',
			expect.objectContaining({ deferRefresh: true }),
		);
	});

	it('asks for a code when the cookie is missing', async () => {
		await expect(getStoryGuestView(GUEST_ID, {})).resolves.toEqual({ verified: false });
	});

	it('refuses to invite guests when email is not set up', async () => {
		mocks.emailEnabled.mockReturnValue(false);
		await expect(
			sendStoryGuestInvites([{ id: GUEST_ID, email: 'ada@example.com' }], {
				sharerName: 'Owner',
				storyTitle: 'Board',
			}),
		).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
	});

	it('returns guests whose invite email did not send', async () => {
		mocks.sendEmail.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('smtp'));

		await expect(
			sendStoryGuestInvites(
				[
					{ id: 'g1', email: 'ada@example.com' },
					{ id: 'g2', email: 'bob@example.com' },
				],
				{ sharerName: 'Owner', storyTitle: 'Board' },
			),
		).resolves.toEqual([{ id: 'g2', email: 'bob@example.com' }]);
	});

	it.each([
		['rows', () => restrictRows()],
		['columns', () => restrictColumns()],
	])('refuses guest invites when the project restricts warehouse %s', async (_label, arrange) => {
		arrange();

		await expect(assertProjectAllowsStoryGuests('project-1')).rejects.toMatchObject({
			code: 'PRECONDITION_FAILED',
			message:
				'This project restricts warehouse rows or columns, so stories cannot be shared with people outside nao.',
		});
	});

	it.each([
		['the project restricts warehouse rows', () => restrictRows()],
		['the project restricts warehouse columns', () => restrictColumns()],
		['the project is deactivated', () => mocks.isProjectDeactivated.mockResolvedValue(true)],
		['the project lost its Enterprise license', () => mocks.hasFeature.mockResolvedValue(false)],
	])('hides a guest link when %s', async (_label, arrange) => {
		arrange();
		const cookies = { [storyGuestCookieName(GUEST_ID)]: generateStoryGuestToken(GUEST_ID) };

		await expect(getStoryGuestView(GUEST_ID, cookies)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(requireVerifiedStoryGuest(GUEST_ID, cookies)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(requestStoryGuestCode(GUEST_ID, '1.1.1.1')).resolves.toBeUndefined();
		expect(mocks.sendEmail).not.toHaveBeenCalled();
	});

	it.each([
		['licensed, the group grants it, email is set up and no table is restricted', true, true, true, [], true],
		['the project has no Enterprise license', false, true, true, [], false],
		['the group does not grant guest sharing', true, false, true, [], false],
		['email is not set up', true, true, false, [], false],
		['a warehouse table is restricted', true, true, true, [{ table: 'orders' }], false],
	])('offers guest invites only when %s', async (_label, licensed, granted, emailEnabled, tables, expected) => {
		mocks.hasFeature.mockResolvedValue(licensed);
		mocks.hasUserGroupFeature.mockResolvedValue(granted);
		mocks.emailEnabled.mockReturnValue(emailEnabled);
		mocks.getProjectRowSecurity.mockResolvedValue({ version: 1, tables });

		await expect(canInviteStoryGuests(INVITER)).resolves.toBe(expected);
		if (expected) {
			expect(mocks.hasUserGroupFeature).toHaveBeenCalledWith('project-1', 'owner-1', 'storyGuestSharing');
			expect(mocks.hasFeature).toHaveBeenCalledWith('row-level-security', { projectId: 'project-1' });
		}
	});

	it('refuses new invites without an Enterprise license, even from a group that grants guest sharing', async () => {
		mocks.hasFeature.mockResolvedValue(false);

		await expect(assertCanInviteStoryGuests(INVITER)).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Inviting people outside nao by email requires an Enterprise license.',
		});
	});

	it('opens a public link without a code or a license', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		mocks.getStoryById.mockResolvedValue({ id: 'story-1', format: 'custom', projectId: 'project-1' });
		mocks.getLatestVersionByStoryId.mockResolvedValue({ storyId: 'story-1', title: 'App' });
		mocks.getStoryOwnerId.mockResolvedValue('owner-1');
		mocks.getActiveThemeForStory.mockResolvedValue(null);

		await expect(getPublicStoryView('public-token')).resolves.toMatchObject({ verified: true, title: 'App' });
		expect(mocks.findStoryPublicLinkTarget).toHaveBeenCalledWith('public-token');
	});

	it.each([
		[
			'the link was turned off or its story archived',
			() => mocks.findStoryPublicLinkTarget.mockResolvedValue(null),
		],
		['the project restricts warehouse rows', () => restrictRows()],
		['the project restricts warehouse columns', () => restrictColumns()],
		['the project is deactivated', () => mocks.isProjectDeactivated.mockResolvedValue(true)],
	])('hides a public link when %s', async (_label, arrange) => {
		arrange();

		await expect(requirePublicStoryViewer('public-token')).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(getPublicStoryView('public-token')).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});

	it('refuses new invites from a user whose groups do not grant guest sharing, before looking at email', async () => {
		mocks.hasUserGroupFeature.mockResolvedValue(false);
		mocks.emailEnabled.mockReturnValue(false);

		await expect(assertCanInviteStoryGuests(INVITER)).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Guest sharing is not enabled for your user group.',
		});
		mocks.hasUserGroupFeature.mockResolvedValue(true);
		await expect(assertCanInviteStoryGuests(INVITER)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
	});

	it('refuses custom story data when the cookie is missing', async () => {
		await expect(requireVerifiedStoryGuest(GUEST_ID, {})).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
	});

	it('opens a custom story for a verified guest with the rows and narratives the owner saved', async () => {
		mocks.getStoryById.mockResolvedValue({
			id: 'story-1',
			format: 'custom',
			chatId: 'chat-1',
			slug: 'app',
		});
		mocks.getStoryOwnerId.mockResolvedValue('owner-1');
		mocks.getCustomStoryVersion.mockResolvedValue({
			title: 'App',
			version: { number: 1 },
			lastRefreshFailure: { errorMessage: 'Table finance_private.payroll does not exist', failedAt: new Date() },
		});
		mocks.getStoredCustomStoryQueryData.mockResolvedValue({ data: [{ n: 1 }], columns: ['n'] });
		mocks.getStoredCustomStoryNarrativesByStoryId.mockResolvedValue({ intro: 'Saved' });

		const token = generateStoryGuestToken(GUEST_ID);
		const cookies = { [storyGuestCookieName(GUEST_ID)]: token };
		const guest = await requireVerifiedStoryGuest(GUEST_ID, cookies);

		await expect(getGuestCustomVersion(guest)).resolves.toEqual({
			title: 'App',
			version: { number: 1 },
			lastRefreshFailure: null,
		});
		await expect(getGuestCustomStoryQueryData(guest, 'q_revenue')).resolves.toEqual({
			data: [{ n: 1 }],
			columns: ['n'],
		});
		await expect(getGuestCustomStoryNarratives(guest)).resolves.toEqual({ intro: 'Saved' });

		expect(mocks.getCustomStoryVersion).toHaveBeenCalledWith('chat-1', 'app');
		expect(mocks.getStoredCustomStoryQueryData).toHaveBeenCalledWith('story-1', 'q_revenue');
		expect(mocks.getStoredCustomStoryNarrativesByStoryId).toHaveBeenCalledWith('story-1');
	});

	it('reads the latest version of a standalone custom story by its id', async () => {
		mocks.getStoryById.mockResolvedValue({
			id: 'story-1',
			format: 'custom',
			chatId: null,
			slug: 'app',
		});
		mocks.getStoryOwnerId.mockResolvedValue('owner-1');
		mocks.getStandaloneCustomStoryVersion.mockResolvedValue({ title: 'App', version: { number: 2 } });

		const token = generateStoryGuestToken(GUEST_ID);
		const guest = await requireVerifiedStoryGuest(GUEST_ID, { [storyGuestCookieName(GUEST_ID)]: token });

		await expect(getGuestCustomVersion(guest)).resolves.toEqual({
			title: 'App',
			version: { number: 2 },
			lastRefreshFailure: null,
		});
		expect(mocks.getStandaloneCustomStoryVersion).toHaveBeenCalledWith('story-1');
	});

	it.each([
		[
			'a set the story names',
			'sales_areas',
			["const [key] = useState('sales_areas');", 'useMapBoundary(key);'],
			true,
		],
		['another set of the project', 'customer_sites', ["useMapBoundary('sales_areas');"], false],
	])('loads %s for a guest', async (_label, key, sources, loads) => {
		mocks.getStoryById.mockResolvedValue({ id: 'story-1', format: 'custom', chatId: 'chat-1', slug: 'app' });
		mocks.getStoryOwnerId.mockResolvedValue('owner-1');
		mocks.getLatestVersionByStoryId.mockResolvedValue({ id: 'version-1' });
		mocks.listVersionFiles.mockResolvedValue(sources.map((content, index) => ({ path: `${index}.jsx`, content })));
		mocks.readStoryMapBoundary.mockResolvedValue({ geojson: {}, joinProperties: [] });
		const token = generateStoryGuestToken(GUEST_ID);
		const guest = await requireVerifiedStoryGuest(GUEST_ID, { [storyGuestCookieName(GUEST_ID)]: token });

		const boundary = await getGuestCustomStoryMapBoundary(guest, key);

		expect(boundary).toEqual(loads ? { geojson: {}, joinProperties: [] } : null);
		expect(mocks.readStoryMapBoundary).toHaveBeenCalledTimes(loads ? 1 : 0);
		expect(mocks.listVersionFiles).toHaveBeenCalledWith('version-1');
	});

	it("checks a classic story's images against the latest version of the guest's own story", async () => {
		const code = '![Logo](gs://acme-assets/logo.png)';
		mocks.getLatestVersionByStoryId.mockResolvedValue({ code });
		mocks.readClassicStoryImages.mockResolvedValue({});
		const token = generateStoryGuestToken(GUEST_ID);
		const guest = await requireVerifiedStoryGuest(GUEST_ID, { [storyGuestCookieName(GUEST_ID)]: token });

		await getGuestStoryImages(guest, ['gs://acme-assets/logo.png']);

		expect(mocks.getLatestVersionByStoryId).toHaveBeenCalledWith('story-1');
		expect(mocks.readClassicStoryImages).toHaveBeenCalledWith({ id: 'story-1', projectId: 'project-1', code }, [
			'gs://acme-assets/logo.png',
		]);
	});
});

function restrictRows() {
	mocks.getProjectRowSecurity.mockResolvedValue({ version: 1, tables: [{ table: 'orders' }] });
}

function restrictColumns() {
	mocks.getProjectColumnSecurity.mockResolvedValue({
		version: 1,
		tables: [{ table: 'customers', restrictedColumns: ['last_name'] }],
	});
}
