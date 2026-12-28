import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';

import type { SqlToken } from '@/lib/sql-highlighter';
import { tokenizeSql } from '@/lib/sql-highlighter';
import { cn } from '@/lib/utils';

export const MAX_CACHED_SQL_QUERIES = 100;

const tokenCache = new Map<string, SqlToken[][]>();

interface SqlQueryDisplayProps {
	query: string;
	className?: string;
}

/** `nao-sql__*` classes let story frames, which have no Tailwind, style the same markup. */
export function SqlQueryDisplay({ query, className }: SqlQueryDisplayProps) {
	const trimmed = query.trim();
	const [lines, setLines] = useState<SqlToken[][] | null>(() => tokenCache.get(trimmed) ?? null);

	useEffect(() => {
		const cached = tokenCache.get(trimmed);
		if (cached) {
			setLines(cached);
			return;
		}
		setLines(null);
		let active = true;
		void layOutQuery(trimmed)
			.then(tokenizeSql)
			.then((tokenized) => {
				cacheTokens(trimmed, tokenized);
				if (active) {
					setLines(tokenized);
				}
			});
		return () => {
			active = false;
		};
	}, [trimmed]);

	const renderedLines = lines ?? toPlainLines(trimmed);

	return (
		<div className={cn('overflow-auto max-h-80 hide-code-header', className)}>
			<pre
				className='sql-query-display nao-sql__content m-0 flex min-h-full w-max min-w-full font-mono text-xs leading-5'
				dir='ltr'
			>
				<span
					aria-hidden
					className='nao-sql__gutter sticky left-0 shrink-0 select-none border-r border-border bg-panel px-3 py-2 text-right text-muted-foreground/60'
				>
					{renderedLines.map((_, lineIndex) => (
						<span key={lineIndex} className='nao-sql__line block'>
							{lineIndex + 1}
						</span>
					))}
				</span>
				<span className='nao-sql__code px-3 py-2'>
					<code className='block'>
						{renderedLines.map((line, lineIndex) => (
							<span key={lineIndex} className='nao-sql__line block min-h-5 whitespace-pre'>
								{line.map((token, tokenIndex) => (
									<span
										key={tokenIndex}
										style={token.style as CSSProperties}
										className='nao-sql__token text-[var(--shiki-light)] dark:text-[var(--shiki-dark)]'
									>
										{token.content}
									</span>
								))}
							</span>
						))}
					</code>
				</span>
			</pre>
		</div>
	);
}

/** Templated queries are shown as written, since the formatter rewrites the spacing of their tags. */
async function layOutQuery(query: string): Promise<string> {
	if (/\{[{%]/.test(query)) {
		return query;
	}
	const { formatSQLInAnyDialect } = await import('@/lib/sql-formatter');
	return formatSQLInAnyDialect(query);
}

function cacheTokens(query: string, lines: SqlToken[][]) {
	tokenCache.set(query, lines);
	if (tokenCache.size > MAX_CACHED_SQL_QUERIES) {
		const oldestQuery = tokenCache.keys().next().value;
		if (oldestQuery !== undefined) {
			tokenCache.delete(oldestQuery);
		}
	}
}

function toPlainLines(code: string): SqlToken[][] {
	return code.split('\n').map((line) => [{ content: line, style: {} }]);
}
