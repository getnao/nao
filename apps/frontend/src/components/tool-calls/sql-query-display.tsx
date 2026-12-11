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
		void tokenizeSql(trimmed).then((tokenized) => {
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
		<div className={cn('overflow-auto max-h-80 hide-code-header px-3 py-2', className)}>
			<pre className='sql-query-display m-0 font-mono text-xs leading-5' dir='ltr'>
				<code className='block'>
					{renderedLines.map((line, lineIndex) => (
						<span key={lineIndex} className='block min-h-5 whitespace-pre'>
							{line.map((token, tokenIndex) => (
								<span
									key={tokenIndex}
									style={token.style as CSSProperties}
									className='text-[var(--shiki-light)] dark:text-[var(--shiki-dark)]'
								>
									{token.content}
								</span>
							))}
						</span>
					))}
				</code>
			</pre>
		</div>
	);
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
