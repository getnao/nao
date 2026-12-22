import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-node';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';

const getProjectByUserId = vi.hoisted(() => vi.fn());

vi.mock('../../src/auth', () => ({ getSession: vi.fn() }));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId,
	getUserRoleInProject: vi.fn(async () => 'admin'),
}));

import {
	assertInMcpAppProject,
	memberOwnedResourceProcedure,
	projectMemberProcedure,
	projectProtectedProcedure,
	protectedProcedure,
	publicProcedure,
	router,
	sessionProcedure,
	storyViewMemberProcedure,
	storyViewProjectProcedure,
} from '../../src/trpc/trpc';
import { HandlerError } from '../../src/utils/error';
import { createTestCaller } from '../helpers/trpc-caller';

const testRouter = router({
	protected: protectedProcedure.query(() => 'app data'),
	public: publicProcedure.query(() => 'public data'),
	session: sessionProcedure.query(() => 'two-factor status'),
});

function createCaller(session: { twoFactorSetupRequired: boolean } | null) {
	return testRouter.createCaller({ session: session && { ...session, user: { id: 'user-1' } } } as never);
}

describe('procedures of a signed-in user', () => {
	it('serves a user who has nothing to set up', async () => {
		expect(await createCaller({ twoFactorSetupRequired: false }).protected()).toBe('app data');
	});

	it('keeps app data from a user who must set up two-factor authentication, but not what the setup needs', async () => {
		const caller = createCaller({ twoFactorSetupRequired: true });

		await expect(caller.protected()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(await caller.session()).toBe('two-factor status');
	});

	it('rejects a visitor who is not signed in', async () => {
		await expect(createCaller(null).session()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
	});

	it('answers a handler error with its own code and message', async () => {
		const failingRouter = router({
			refused: protectedProcedure.query(() => {
				throw new HandlerError('FORBIDDEN', 'Viewers cannot perform this action');
			}),
		});
		await expect(createTestCaller(failingRouter).refused()).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Viewers cannot perform this action',
		});
	});
});

describe('procedures of a selected project', () => {
	const projectRouter = router({
		read: projectProtectedProcedure.query(({ ctx }) => ctx.project.id),
		write: projectProtectedProcedure.mutation(({ ctx }) => ctx.project.id),
	});
	const caller = projectRouter.createCaller({
		session: { user: { id: 'user-1' } },
		selectedProjectId: 'lost-project',
	} as never);

	it('reads the fallback of a project the user lost, but refuses to write on it', async () => {
		getProjectByUserId.mockImplementation(async (_userId, _selectedProjectId, { fallbackWhenInaccessible }) =>
			fallbackWhenInaccessible ? { id: 'own-project' } : null,
		);

		expect(await caller.read()).toBe('own-project');
		await expect(caller.write()).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: expect.stringContaining('no longer have access'),
		});
	});
});

const STORY_OWNERS: Record<string, string | undefined> = { mine: 'user-1', theirs: 'user-2' };

describe('procedures reached with an MCP app session', () => {
	const appRouter = router({
		protected: protectedProcedure.query(() => 'account data'),
		session: sessionProcedure.query(() => 'two-factor status'),
		project: storyViewProjectProcedure.query(({ ctx }) => ctx.project.id),
		projectSecrets: projectProtectedProcedure.query(() => 'env vars'),
		storyOfProject: storyViewMemberProcedure.input(z.string()).query(({ ctx, input: storyProjectId }) => {
			assertInMcpAppProject(ctx, storyProjectId, 'Story');
			return 'story';
		}),
		shareStory: storyViewMemberProcedure.mutation(() => 'shared'),
		runStoryQuery: projectMemberProcedure.meta({ viewsInMcpApp: true }).mutation(() => 'rows'),
		renameStory: storyViewMemberProcedure.meta({ savesInMcpApp: true }).mutation(() => 'renamed'),
		ownStory: memberOwnedResourceProcedure(async (storyId) => STORY_OWNERS[storyId], 'story')
			.meta({ readsInMcpApp: true })
			.input(z.object({ storyId: z.string() }))
			.query(() => 'story'),
	});
	const caller = appRouter.createCaller({
		session: null,
		mcpAppSession: { user: { id: 'user-1' }, projectId: 'app-project', twoFactorSetupRequired: false },
		selectedProjectId: 'app-project',
	} as never);

	it('serves the project the session was opened for', async () => {
		getProjectByUserId.mockResolvedValue({ id: 'app-project' });

		expect(await caller.project()).toBe('app-project');
	});

	it('refuses another project the user can reach', async () => {
		getProjectByUserId.mockResolvedValue({ id: 'other-project' });

		await expect(caller.project()).rejects.toMatchObject({ code: 'FORBIDDEN' });
	});

	it('serves a resource of its project from a procedure that checks it', async () => {
		expect(await caller.storyOfProject('app-project')).toBe('story');
	});

	it('answers not found for a resource of another project', async () => {
		await expect(caller.storyOfProject('other-project')).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});

	it('refuses a read of its project that displaying a story does not need', async () => {
		getProjectByUserId.mockResolvedValue({ id: 'app-project' });

		await expect(caller.projectSecrets()).rejects.toMatchObject({ code: 'FORBIDDEN' });
	});

	it('refuses a mutation that is not marked, so the view in the conversation cannot share the story', async () => {
		await expect(caller.shareStory()).rejects.toMatchObject({ code: 'FORBIDDEN' });
	});

	it.each([
		['that displaying a story needs', 'runStoryQuery', 'rows'],
		['that saves an exact change of the user', 'renameStory', 'renamed'],
	] as const)('runs a mutation %s', async (_label, name, result) => {
		expect(await caller[name]()).toBe(result);
	});

	it.each([
		['serves', 'mine', undefined],
		['answers not found for', 'theirs', 'NOT_FOUND'],
		['answers not found for', 'unknown', 'NOT_FOUND'],
	])('%s a resource by its owner', async (_label, storyId, code) => {
		const read = caller.ownStory({ storyId });
		await (code ? expect(read).rejects.toMatchObject({ code }) : expect(read).resolves.toBe('story'));
	});

	it.each(['protected', 'session'] as const)(
		'refuses %s procedures, which are not tied to a project',
		async (name) => {
			await expect(caller[name]()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
		},
	);
});

describe('procedures of a traced request', () => {
	it('records each procedure as a span of its request', async () => {
		const exporter = new InMemorySpanExporter();
		trace.setGlobalTracerProvider(new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }));
		const requestSpan = trace.getTracer('test').startSpan('GET /api/trpc/:path');

		await testRouter.createCaller({ session: null, requestSpan } as never).public();
		trace.disable();

		const [procedureSpan] = exporter.getFinishedSpans();
		expect(procedureSpan.name).toBe('trpc public');
		expect(procedureSpan.parentSpanContext?.spanId).toBe(requestSpan.spanContext().spanId);
	});
});
