import { describe, expect, it } from 'vitest';

import { findVisualsWithoutQuery } from '../../src/utils/story-kit-query-warnings';

const KIT_IMPORT = 'import { Block, KpiCard, DataTable } from "@nao/story-kit";';
const TREND_FILE = {
	path: 'components/trend.jsx',
	content: 'import { LineChart } from "recharts";\nexport function Trend() { return <LineChart data={rows} />; }',
};
const SECTION_FILE = {
	path: 'components/section.jsx',
	content: 'import { Trend } from "./trend";\nexport function Section() { return <div><Trend /></div>; }',
};

describe('findVisualsWithoutQuery', () => {
	it.each([
		{ name: 'a kit block with a queryId', body: '<KpiCard queryId="query_1" title="Revenue" />' },
		{ name: 'browser-computed rows with their source queryId', body: '<KpiCard data={rows} queryId="query_1" />' },
		{ name: 'a block running its own sql', body: '<DataTable sql={drilldown} databaseId="warehouse" />' },
		{ name: 'a queryId computed in code', body: '<DataTable queryId={ids.orders} />' },
		{ name: 'props spread from elsewhere', body: '<DataTable {...tableProps} />' },
	])('accepts $name', ({ body }) => {
		const app = `${KIT_IMPORT}\nexport default function App() { return ${body}; }`;
		expect(findVisualsWithoutQuery([{ path: 'app.jsx', content: app }])).toEqual([]);
	});

	it.each([
		{ name: 'no queryId', body: '<KpiCard data={rows} />' },
		{ name: 'an empty queryId', body: '<KpiCard queryId="" />' },
		{ name: 'a null queryId', body: '<KpiCard queryId={null} />' },
	])('flags a kit block with $name', ({ body }) => {
		const app = `${KIT_IMPORT}\nexport default function App() { return ${body}; }`;
		expect(findVisualsWithoutQuery([{ path: 'app.jsx', content: app }])).toEqual([
			'app.jsx:2: <KpiCard> has no queryId, so its SQL cannot be viewed. Pass the queryId of the query it shows.',
		]);
	});

	it('flags a Recharts chart only when no Block holds it', () => {
		const chart = (path: string) => ({
			path,
			content:
				'import { LineChart } from "recharts";\nexport function Trend() { return <LineChart data={rows} />; }',
		});
		const wrapping = {
			path: 'app.jsx',
			content: `import { Block } from "@nao/story-kit";
import { Trend } from "./components/trend";
export default function App() { return <Block kind="chart" queryId="q"><Trend /></Block>; }`,
		};

		expect(
			findVisualsWithoutQuery([wrapping, chart('components/trend.jsx'), chart('components/other.jsx')]),
		).toEqual([
			'components/other.jsx:2: the Recharts <LineChart> is not inside a <Block kind="chart" queryId="...">, so its SQL cannot be viewed.',
		]);
	});

	it.each([
		{
			name: 'a nested component inside a Block',
			component: 'Section',
			body: '<Block kind="chart" queryId="q"><Section /></Block>',
			components: [SECTION_FILE, TREND_FILE],
			expected: [],
		},
		{
			name: 'a component rendered both inside and outside a Block',
			component: 'Trend',
			body: '<><Block kind="chart" queryId="q"><Trend /></Block><Trend /></>',
			components: [TREND_FILE],
			expected: [
				'components/trend.jsx:2: the Recharts <LineChart> is not inside a <Block kind="chart" queryId="...">, so its SQL cannot be viewed.',
			],
		},
	])('follows coverage through $name', ({ component, body, components, expected }) => {
		const app = `import { Block } from "@nao/story-kit";
import { ${component} } from "./components/${component.toLowerCase()}";
export default function App() { return ${body}; }`;

		expect(findVisualsWithoutQuery([{ path: 'app.jsx', content: app }, ...components])).toEqual(expected);
	});

	it('flags a table of your own outside a Block', () => {
		const app = `import { Block } from "@nao/story-kit";
export default function App() {
	return <div>
		<Block kind="table" queryId="q1"><table /></Block>
		<table />
	</div>;
}`;

		expect(findVisualsWithoutQuery([{ path: 'app.jsx', content: app }])).toEqual([
			'app.jsx:5: the <table> is not inside a <Block kind="table" queryId="...">, so its SQL cannot be viewed.',
		]);
	});

	it('flags a Recharts chart beside a Block, not one inside it', () => {
		const app = `import { Block } from "@nao/story-kit";
import { BarChart, LineChart } from "recharts";
export default function App() {
	return <div>
		<Block kind="chart" queryId="q1"><BarChart data={rows} /></Block>
		<LineChart data={rows} />
	</div>;
}`;

		expect(findVisualsWithoutQuery([{ path: 'app.jsx', content: app }])).toEqual([
			'app.jsx:6: the Recharts <LineChart> is not inside a <Block kind="chart" queryId="...">, so its SQL cannot be viewed.',
		]);
	});

	it('ignores files that are not scripts or do not parse', () => {
		expect(
			findVisualsWithoutQuery([
				{ path: 'app.css', content: '<KpiCard />' },
				{ path: 'broken.jsx', content: `${KIT_IMPORT}\n<KpiCard` },
			]),
		).toEqual([]);
	});
});
