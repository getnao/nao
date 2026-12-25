import { describe, expect, it } from 'vitest';

import {
	appendKitBlock,
	applyKitBlockChange,
	findLayoutFile,
	injectDataTableFormats,
	listKitVisuals,
	matchesKitBlock,
	parseKitSource,
	StoryKitJsxEditError,
} from '../../src/utils/story-kit-jsx';

const SOURCE = `import { KpiCard } from '@nao/story-kit';

export default function App() {
	return <KpiCard queryId="query_1" title="Revenue" format="currency" />;
}
`;

function editFirstBlock(change: { set: Record<string, unknown>; unset: string[] }): string {
	const kitSource = parseKitSource('app.jsx', SOURCE)!;
	return applyKitBlockChange(SOURCE, kitSource, kitSource.elements[0], change);
}

describe('applyKitBlockChange', () => {
	it('replaces a prop that is both unset and set instead of corrupting the element', () => {
		const edited = editFirstBlock({ set: { title: 'Sales' }, unset: ['title'] });

		expect(edited).toContain('<KpiCard queryId="query_1" title="Sales" format="currency" />');
	});

	it('still removes props that are only unset', () => {
		const edited = editFirstBlock({ set: {}, unset: ['format'] });

		expect(edited).toContain('<KpiCard queryId="query_1" title="Revenue" />');
	});

	it('writes an object prop that the block is still found by on the next edit', () => {
		const settings = { palette: 'warm', steps: [{ label: 'Volume', visible: true }] };
		const edited = editFirstBlock({ set: { settings }, unset: [] });
		const element = parseKitSource('app.jsx', edited)!.elements[0];

		const props = { queryId: 'query_1', title: 'Revenue', format: 'currency', settings };
		expect(matchesKitBlock(element, { component: 'KpiCard', props })).toBe(true);
	});
});

const PLUGIN_CHART = {
	component: 'Chart' as const,
	props: { queryId: 'query_2', type: 'ouistiti', title: 'Top customers', xKey: 'customer', series: ['total_paid'] },
};

describe('appendKitBlock', () => {
	it('adds the block at the end of the layout and imports its component', () => {
		const source = `import { KpiCard } from '@nao/story-kit';

export default function App() {
	return (
		<main className="page">
			<KpiCard queryId="query_1" title="Revenue" />
		</main>
	);
}
`;

		const appended = appendKitBlock('app.jsx', source, PLUGIN_CHART);

		expect(appended).toContain("import { KpiCard, Chart } from '@nao/story-kit';");
		expect(appended).toMatch(
			/<KpiCard queryId="query_1" title="Revenue" \/>\s*<Chart queryId="query_2" type="ouistiti" title="Top customers" xKey="customer" series=\{\["total_paid"\]\} \/>\s*<\/main>/,
		);
	});

	it('reuses an existing import and follows a default export declared elsewhere', () => {
		const source = `import { Chart } from '@nao/story-kit';

const App = () => <>
	<h1>Sales</h1>
</>;

export default App;
`;

		const appended = appendKitBlock('app.jsx', source, PLUGIN_CHART);

		expect(appended.match(/import/g)).toHaveLength(1);
		expect(appended).toMatch(/<h1>Sales<\/h1>\s*<Chart queryId="query_2"[^>]*\/>\s*<\/>/);
	});

	it('imports the component under an alias when the file already has a name of its own for it', () => {
		const source = `import { KpiCard } from '@nao/story-kit';

function Chart() {
	return <svg />;
}

export default function App() {
	return (
		<main>
			<Chart />
		</main>
	);
}
`;

		const appended = appendKitBlock('app.jsx', source, PLUGIN_CHART);

		expect(appended).toContain("import { KpiCard, Chart as KitChart } from '@nao/story-kit';");
		expect(appended).toMatch(/<Chart \/>\s*<KitChart queryId="query_2"[^>]*\/>\s*<\/main>/);
		expect(parseKitSource('app.jsx', appended)).not.toBeNull();
	});

	it('adds the component to a value import of the kit, never to a type-only one', () => {
		const source = `import { KpiCard, type Theme } from '@nao/story-kit';
import type { ChartProps } from '@nao/story-kit';

export default function App() {
	return (
		<main>
			<KpiCard queryId="query_1" />
		</main>
	);
}
`;

		const appended = appendKitBlock('app.tsx', source, PLUGIN_CHART);

		expect(appended).toContain("import { KpiCard, Chart, type Theme } from '@nao/story-kit';");
		expect(appended).toContain("import type { ChartProps } from '@nao/story-kit';");
	});

	it('does not treat a component imported as a type as already imported', () => {
		const source = `import type { Chart } from '@nao/story-kit';

export default function App() {
	return <main></main>;
}
`;

		const appended = appendKitBlock('app.tsx', source, PLUGIN_CHART);

		expect(appended).toMatch(/^import \{ Chart as KitChart \} from "@nao\/story-kit";\n/);
		expect(appended).toMatch(/<KitChart queryId="query_2"/);
	});

	it('imports the kit when the file does not use it yet', () => {
		const source = 'export default function App() {\n\treturn <main></main>;\n}\n';

		const appended = appendKitBlock('app.jsx', source, PLUGIN_CHART);

		expect(appended.startsWith('import { Chart } from "@nao/story-kit";\n')).toBe(true);
	});

	it('gives the block a slide of its own in a deck', () => {
		const source = `import { Slide, Slides } from '@nao/story-kit';

export default function App() {
	return (
		<Slides>
			<Slide title="Intro">Hello</Slide>
		</Slides>
	);
}
`;

		const appended = appendKitBlock('app.jsx', source, PLUGIN_CHART);

		expect(appended).toContain("import { Slide, Slides, Chart } from '@nao/story-kit';");
		expect(appended).toMatch(
			/<Slide title="Top customers">\s*<Chart queryId="query_2"[^>]*\/>\s*<\/Slide>\s*<\/Slides>/,
		);
	});

	it('adds the slide inside a deck wrapped in a fragment', () => {
		const source = `import { Slide, Slides } from '@nao/story-kit';

export default function App() {
	return (
		<>
			<h1>Report</h1>
			<Slides>
				<Slide title="Intro">Hello</Slide>
			</Slides>
		</>
	);
}
`;

		const appended = appendKitBlock('app.jsx', source, PLUGIN_CHART);

		expect(appended).toMatch(
			/<Slide title="Top customers">\s*<Chart queryId="query_2"[^>]*\/>\s*<\/Slide>\s*<\/Slides>\s*<\/>/,
		);
	});

	it('refuses a layout it cannot find instead of guessing', () => {
		const source = "import { memo } from 'react';\n\nexport default memo(() => <main />);\n";

		expect(() => appendKitBlock('app.jsx', source, PLUGIN_CHART)).toThrow(StoryKitJsxEditError);
	});
});

describe('findLayoutFile', () => {
	const rendering = (element: string, imports: string) =>
		`${imports}\n\nexport default function Component() {\n\treturn ${element};\n}\n`;

	it.each([
		[
			'follows a component the entry only renders to its file',
			rendering('<Report />', "import Report from './report';"),
			rendering('<Deck />', "import Deck from '../slides';"),
			'slides/index.jsx',
		],
		[
			'keeps the entry when the component wraps the blocks',
			rendering('<Report><h1>Sales</h1></Report>', "import Report from './report';"),
			rendering('<main />', ''),
			'app.jsx',
		],
		[
			'stops on components that render each other',
			rendering('<Report />', "import Report from './report';"),
			rendering('<App />', "import App from '../app';"),
			'app.jsx',
		],
	])('%s', (_case, app, report, expected) => {
		const files = [
			{ path: 'app.jsx', content: app },
			{ path: 'report/index.jsx', content: report },
			{ path: 'slides/index.jsx', content: rendering('<main></main>', '') },
		];

		expect(findLayoutFile(files, files[0]).path).toBe(expected);
	});

	it.each([
		['./report', ['report.js', 'report.jsx', 'report/index.jsx'], 'report.jsx'],
		['./report/index.jsx', ['report.jsx', 'report/index.jsx'], 'report/index.jsx'],
	])('follows %s to the file the story builder renders', (module, paths, expected) => {
		const entry = { path: 'app.jsx', content: rendering('<Report />', `import Report from '${module}';`) };
		const files = [entry, ...paths.map((path) => ({ path, content: rendering('<main></main>', '') }))];

		expect(findLayoutFile(files, entry).path).toBe(expected);
	});
});

describe('injectDataTableFormats', () => {
	const FORMATS = { q1: { revenue: { type: 'color-scale' as const, color: '#ff0000' } } };
	const appWith = (tables: string) =>
		`import { DataTable } from '@nao/story-kit';\n\nexport default function App() {\n\treturn <main>${tables}</main>;\n}\n`;

	it('gives every table of a formatted query its chat formatting', () => {
		const injected = injectDataTableFormats(
			'app.jsx',
			appWith('<DataTable queryId="q1" title="A" /><DataTable queryId="q1" title="B" />'),
			FORMATS,
		);

		const tables = parseKitSource('app.jsx', injected)!.elements;
		expect(tables.map((table) => table.attributes.find((a) => a.name === 'conditionalFormats')?.value)).toEqual([
			FORMATS.q1,
			FORMATS.q1,
		]);
	});

	it.each([
		{ case: 'formats of its own', table: '<DataTable queryId="q1" conditionalFormats={{}} />' },
		{ case: 'a query without formatting', table: '<DataTable queryId="q2" />' },
		{ case: 'a computed query id', table: '<DataTable queryId={id} />' },
		{ case: 'spread props', table: '<DataTable queryId="q1" {...props} />' },
	])('leaves a table with $case untouched', ({ table }) => {
		const source = appWith(table);

		expect(injectDataTableFormats('app.jsx', source, FORMATS)).toBe(source);
	});
});

describe('listKitVisuals', () => {
	it('lists the visuals of the page in order, with their kind and literal title', () => {
		const source = `import { Block, BarChart, DataTable, KpiCard, LineChart, PointMap } from '@nao/story-kit';
import * as Kit from '@nao/story-kit';
import { BarChart as RechartsBar } from 'recharts';

export default function Page({ label }) {
	return (
		<>
			<KpiCard queryId="q" title="Revenue" valueKey="revenue" />
			<BarChart queryId="q" title="By region" horizontal />
			<LineChart queryId="q" title={label} area stacked />
			<Kit.Chart queryId="q" title="Share" type="donut" />
			<DataTable queryId="q" title="Orders" />
			<PointMap queryId="q" title="Stores" />
			<Block kind="funnel" queryId="q" title="Signup funnel">
				<RechartsBar data={[]} />
			</Block>
			<Block kind="heatmap" queryId="q" title="Orders by hour" />
			<Block kind="kpi" queryId="q" title="Active users">
				<KpiCard queryId="q" title="Inside the block" valueKey="users" />
			</Block>
			<p>Not a visual</p>
		</>
	);
}`;

		expect(listKitVisuals('app.jsx', source)).toEqual([
			{ title: 'Revenue', kind: 'kpi_card' },
			{ title: 'By region', kind: 'horizontal_bar' },
			{ kind: 'stacked_area' },
			{ title: 'Share', kind: 'donut' },
			{ title: 'Orders', kind: 'table' },
			{ title: 'Stores', kind: 'map' },
			{ title: 'Signup funnel', kind: 'chart' },
			{ title: 'Orders by hour', kind: 'chart' },
			{ title: 'Active users', kind: 'kpi_card' },
		]);
	});

	it.each([
		{
			code: `import { BarChart } from 'recharts';\nexport default () => <BarChart data={[]} />;`,
			reason: 'Recharts',
		},
		{ code: 'export default () => <Chart type="bar" />;', reason: 'a component of the page itself' },
		{ code: 'export default () => <Chart', reason: 'code that does not parse' },
	])('ignores $reason', ({ code }) => {
		expect(listKitVisuals('app.jsx', code)).toEqual([]);
	});
});
