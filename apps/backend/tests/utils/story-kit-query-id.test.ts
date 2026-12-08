import { describe, expect, it } from 'vitest';

import { visualQueryIdWarnings } from '../../src/utils/story-kit-query-id';

describe('visualQueryIdWarnings', () => {
	it.each([
		{
			name: 'a kit chart with queryId',
			source: `import { BarChart } from "@nao/story-kit";
export default function App() {
  return <BarChart queryId="query_1" title="Revenue" />;
}`,
		},
		{
			name: 'Recharts wrapped in a Block with queryId',
			source: `import { Block } from "@nao/story-kit";
import { BarChart } from "recharts";
export default function App() {
  return (
    <Block kind="chart" queryId="query_1" title="Revenue">
      <BarChart data={[]} />
    </Block>
  );
}`,
		},
		{
			name: 'a namespaced kit block with a dynamic queryId',
			source: `import * as Kit from "@nao/story-kit";
export default function App() {
  return <Kit.KpiCard queryId={id} title="KPI" />;
}`,
		},
	])('does not warn on $name', ({ source }) => {
		expect(visualQueryIdWarnings([{ path: 'app.jsx', content: source }])).toEqual([]);
	});

	it('warns when a kit visual has no queryId', () => {
		const source = `import { BarChart } from "@nao/story-kit";
export default function App() {
  return <BarChart title="Revenue" data={rows} />;
}`;

		expect(visualQueryIdWarnings([{ path: 'app.jsx', content: source }])).toEqual([
			'app.jsx: <BarChart> has no queryId. Pass queryId on the kit block (one query per visual), or wrap it in <Block kind="chart|table|kpi" queryId={…} title description>, so users can view its SQL.',
		]);
	});

	it('warns when Recharts is not wrapped in a Block', () => {
		const source = `import { LineChart } from "recharts";
export default function App() {
  return <LineChart data={rows} />;
}`;

		expect(visualQueryIdWarnings([{ path: 'charts/trend.jsx', content: source }])).toEqual([
			'charts/trend.jsx: a recharts <LineChart> is not wrapped in <Block kind="chart" queryId={…}>. Wrap it so users can view its SQL, edit and ask.',
		]);
	});

	it('warns on an empty queryId and ignores non-script files', () => {
		const source = `import { DataTable } from "@nao/story-kit";
export default function App() {
  return <DataTable queryId="" title="Rows" />;
}`;

		expect(
			visualQueryIdWarnings([
				{ path: 'app.jsx', content: source },
				{ path: 'app.css', content: '.page { color: red; }' },
			]),
		).toHaveLength(1);
	});
});
