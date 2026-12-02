import type { readPastChat } from '@nao/shared/tools';

import { Block, CodeBlock, Span, XML } from '../../lib/markdown';

export const ReadPastChatOutput = ({ output }: { output: readPastChat.Output }) => (
	<Block>
		<Span>
			Chat "{output.title}" (chat_id: {output.chat_id}) by {output.author}.
		</Span>
		<Span>Its past query results are not included: re-run a query before stating a number from it.</Span>
		<Span>
			If your answer reuses it, say so and link it: [{output.title}]({output.url})
		</Span>
		{output.messages.map((message, index) => (
			<PastChatMessage key={index} message={message} />
		))}
	</Block>
);

const PastChatMessage = ({ message }: { message: readPastChat.Message }) => (
	<XML tag={message.role === 'user' ? 'question' : 'answer'}>
		{message.text?.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}
		{message.queries.length > 0 &&
			message.queries.map((query, index) => <PastQuery key={`query-${index}`} query={query} />)}
		{message.charts.length > 0 &&
			message.charts.map((chart, index) => <PastChart key={`chart-${index}`} chart={chart} />)}
	</XML>
);

const PastQuery = ({ query }: { query: readPastChat.Query }) => (
	<Block separator={'\n'}>
		<Span>{describeQuery(query)}</Span>
		{query.sql !== null ? (
			<CodeBlock header='sql'>{query.sql}</CodeBlock>
		) : (
			<CodeBlock header='json'>{JSON.stringify(query.semantic_query)}</CodeBlock>
		)}
	</Block>
);

const PastChart = ({ chart }: { chart: readPastChat.Chart }) => (
	<Block separator={'\n'}>
		<Span>
			Chart of query {chart.query_id ?? 'unknown'}: to redraw it, re-run that query and call display_chart with
			the new query_id and these settings:
		</Span>
		<CodeBlock header='json'>{JSON.stringify(chart.settings)}</CodeBlock>
	</Block>
);

const describeQuery = (query: readPastChat.Query) => {
	const tool = query.sql !== null ? 'execute_sql' : 'execute_semantic_query';
	const details = [query.query_id, query.name && `"${query.name}"`, query.database_id && `on ${query.database_id}`];
	return `Query ${details.filter(Boolean).join(' ')} (re-run with ${tool}):`;
};
