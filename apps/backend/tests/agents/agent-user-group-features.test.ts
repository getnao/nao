import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getStoryById: vi.fn(),
	getStoryByChatAndSlug: vi.fn(),
	getLatestVersionByStoryId: vi.fn(),
	createStoryVersionSteps: vi.fn(),
}));

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/db/query-steps', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/db/query-steps')>();
	return { ...actual, runStepsInTransaction: vi.fn((steps) => actual.runSteps(steps(), {} as never)) };
});
vi.mock('../../src/services/story-edit-lock.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/story-edit-lock.service')>()),
	acquireStoryEditLock: vi.fn(async () => undefined),
}));
vi.mock('../../src/queries/story.queries', () => ({
	getStoryById: mocks.getStoryById,
	getStoryByChatAndSlug: mocks.getStoryByChatAndSlug,
	getLatestVersionByStoryId: mocks.getLatestVersionByStoryId,
	createStoryVersionSteps: mocks.createStoryVersionSteps,
	StoryVersionConflictError: class extends Error {},
}));
vi.mock('../../src/queries/chart-image', () => ({
	getDisplayChartTableFormatsForChat: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../src/queries/story-folder.queries', () => ({
	saveStoryInPrivateRoot: vi.fn(),
}));
vi.mock('../../src/services/story-template-validation', () => ({
	getStoryTemplateWarnings: vi.fn().mockResolvedValue([]),
}));

import storyTool from '../../src/agents/tools/story';
import { env } from '../../src/env';
import { getMentionedConnectors, resolveStoryMode } from '../../src/services/agent';
import { resolveAgentUserGroupAccess } from '../../src/services/user-group-feature-access.service';
import { createToolContext, executeTool } from '../helpers/tool-context';

describe('agent user group feature tools', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('suppresses stale Story-mode mentions while restricted', () => {
		const mentions = [{ id: '__story__', label: 'Story mode', trigger: '#' }];
		const restrictedAccess = resolveAgentUserGroupAccess([], { story: {} });
		const allowedAccess = resolveAgentUserGroupAccess(['storyCreation'], { story: {} });

		expect(resolveStoryMode(mentions, restrictedAccess)).toBeNull();
		expect(resolveStoryMode(mentions, allowedAccess)).toBe('classic');
	});

	it('points the agent at the mentioned MCP servers the user is granted', () => {
		const mentions = ['connector:linear', 'connector:github', 'connector:linear', 'warehouse.public.orders'].map(
			(id) => ({ id, label: id, trigger: '@' }),
		);

		expect(getMentionedConnectors(mentions, { mode: 'all' })).toEqual(['linear', 'github']);
		expect(
			getMentionedConnectors(mentions, { mode: 'restricted', grants: [{ kind: 'server', server: 'linear' }] }),
		).toEqual(['linear']);
		expect(getMentionedConnectors(undefined, { mode: 'all' })).toEqual([]);
	});

	it('picks the custom story mode only when the instance and the user group allow it', () => {
		const custom = { id: '__custom_story__', label: 'Custom story mode', trigger: '#' };
		const classic = { id: '__story__', label: 'Story mode', trigger: '#' };
		const access = resolveAgentUserGroupAccess(['storyCreation', 'customStoryCreation'], { story: {} });
		const withoutCustom = resolveAgentUserGroupAccess(['storyCreation'], { story: {} });

		const initial = env.CUSTOM_STORIES_ENABLED;
		try {
			env.CUSTOM_STORIES_ENABLED = true;
			expect(resolveStoryMode([custom], access)).toBe('custom');
			expect(resolveStoryMode([classic, custom], access)).toBe('custom');
			expect(resolveStoryMode([custom], withoutCustom)).toBeNull();
			expect(resolveStoryMode([classic, custom], withoutCustom)).toBe('classic');

			env.CUSTOM_STORIES_ENABLED = false;
			expect(resolveStoryMode([custom], access)).toBeNull();
			expect(resolveStoryMode([classic, custom], access)).toBe('classic');
		} finally {
			env.CUSTOM_STORIES_ENABLED = initial;
		}
	});

	it('rejects restricted Story creation before accessing persistence', async () => {
		const output = await executeRestrictedStory({
			action: 'create',
			id: 'new-story',
			title: 'New Story',
			code: '# New',
		});

		expect(output).toMatchObject({
			success: false,
			id: 'new-story',
			error: 'Story creation is unavailable for this user in this project.',
		});
		expect(mocks.getStoryByChatAndSlug).not.toHaveBeenCalled();
		expect(mocks.createStoryVersionSteps).not.toHaveBeenCalled();
	});

	it.each([
		{
			action: 'update' as const,
			input: { search: 'Old', replace: 'Updated' },
			expectedCode: '# Updated',
		},
		{
			action: 'replace' as const,
			input: { code: '# Replaced' },
			expectedCode: '# Replaced',
		},
	])('allows restricted users to run Story $action', async ({ action, input, expectedCode }) => {
		mocks.getStoryById.mockResolvedValue({
			id: 'story-1',
			chatId: 'chat-id',
			slug: 'existing-story',
			format: 'classic',
		});
		mocks.getLatestVersionByStoryId.mockResolvedValue({
			code: '# Old',
			version: 1,
			title: 'Existing Story',
		});
		mocks.createStoryVersionSteps.mockImplementation(function* (values) {
			yield* [];
			return { ...values, version: 2 };
		});

		const output = await executeRestrictedStory({ action, id: 'story-1', ...input });

		expect(output).toMatchObject({ success: true, code: expectedCode, version: 2 });
		expect(mocks.createStoryVersionSteps).toHaveBeenCalledWith(
			expect.objectContaining({ action, slug: 'existing-story', code: expectedCode }),
		);
	});
});

function executeRestrictedStory(input: Parameters<NonNullable<typeof storyTool.execute>>[0]) {
	return executeTool(storyTool, input, createToolContext({ chatId: 'chat-id', userGroupFeatures: [] }));
}
