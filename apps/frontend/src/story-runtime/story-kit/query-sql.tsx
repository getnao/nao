import { useEffect, useState } from 'react';
import { SqlQueryDisplay } from '../../components/tool-calls/sql-query-display';
import { requestQuerySql } from '../story-host';

type QuerySqlState =
	| { status: 'loading'; sql: null; error: null }
	| { status: 'success'; sql: string; error: null }
	| { status: 'error'; sql: null; error: string };

const LOADING: QuerySqlState = { status: 'loading', sql: null, error: null };

const querySqlCache = new Map<string, Promise<string>>();

export function QuerySql({ queryId }: { queryId: string }) {
	const state = useQuerySql(queryId);

	if (state.status === 'loading') {
		return <div className='nao-skeleton' aria-busy='true' />;
	}
	if (state.status === 'error') {
		return <div className='nao-block__state nao-block__state--error'>{state.error}</div>;
	}
	return <SqlQueryDisplay query={state.sql} className='nao-sql' />;
}

function useQuerySql(queryId: string): QuerySqlState {
	const [state, setState] = useState<QuerySqlState>(LOADING);

	useEffect(() => {
		let cancelled = false;
		setState(LOADING);
		fetchQuerySql(queryId).then(
			(sql) => !cancelled && setState({ status: 'success', sql, error: null }),
			(error: unknown) =>
				!cancelled &&
				setState({ status: 'error', sql: null, error: error instanceof Error ? error.message : String(error) }),
		);
		return () => {
			cancelled = true;
		};
	}, [queryId]);

	return state;
}

function fetchQuerySql(queryId: string): Promise<string> {
	const cached = querySqlCache.get(queryId);
	if (cached) {
		return cached;
	}
	const request = requestQuerySql(queryId);
	querySqlCache.set(queryId, request);
	request.catch(() => querySqlCache.delete(queryId));
	return request;
}
