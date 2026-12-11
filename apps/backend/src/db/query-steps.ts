import { db, type DBExecutor, type DBTransaction } from './db';
import dbConfig, { Dialect } from './dbConfig';

/** One query of a multi-step write, runnable synchronously inside a SQLite transaction or awaited anywhere else. */
interface QueryStep {
	sync(transaction: DBTransaction): unknown;
	promise(executor: DBExecutor): Promise<unknown>;
}

/**
 * Logic written once as a generator that yields its queries, so the same code runs on both databases.
 * Bun's SQLite driver only rolls back a transaction whose queries all run synchronously, which an `await` breaks.
 * A failing query throws inside the generator, so it can catch the error as it would an awaited query's.
 */
export type Steps<Result> = Generator<QueryStep, Result, unknown>;

/** Runs the steps in one transaction that is rolled back as a whole when any step throws. */
export async function runStepsInTransaction<Result>(steps: () => Steps<Result>): Promise<Result> {
	if (dbConfig.dialect === Dialect.Sqlite) {
		return db.transaction((transaction) => runStepsSync(steps(), transaction), { behavior: 'immediate' });
	}
	return db.transaction((transaction) => runSteps(steps(), transaction));
}

export function runStepsSync<Result>(steps: Steps<Result>, transaction: DBTransaction): Result {
	let next = steps.next();
	while (!next.done) {
		const step = next.value;
		let result: unknown;
		try {
			result = step.sync(transaction);
		} catch (error) {
			next = steps.throw(error);
			continue;
		}
		next = steps.next(result);
	}
	return next.value;
}

export async function runSteps<Result>(steps: Steps<Result>, executor: DBExecutor = db): Promise<Result> {
	let next = steps.next();
	while (!next.done) {
		const step = next.value;
		let result: unknown;
		try {
			result = await step.promise(executor);
		} catch (error) {
			next = steps.throw(error);
			continue;
		}
		next = steps.next(result);
	}
	return next.value;
}

export function* rows<Query extends { all(): unknown[]; execute(): Promise<unknown> }>(
	build: (executor: DBExecutor) => Query,
): Steps<ReturnType<Query['all']>> {
	return (yield {
		sync: (transaction) => build(transaction).all(),
		promise: (executor) => build(executor).execute(),
	}) as ReturnType<Query['all']>;
}

export function* write(build: (executor: DBExecutor) => { run(): unknown; execute(): Promise<unknown> }): Steps<void> {
	yield {
		sync: (transaction) => build(transaction).run(),
		promise: (executor) => build(executor).execute(),
	};
}

/** Reuses a query function that already has a synchronous SQLite variant. */
export function* call<Result>(step: {
	sync(transaction: DBTransaction): Result;
	promise(executor: DBExecutor): Promise<Result>;
}): Steps<Result> {
	return (yield step) as Result;
}
