import { INLINE_PAGE_WIDTH } from '@nao/shared/inline-page';

import { renderStoryKitGuide } from '../../components/ai/story-kit-guide';
import type { InternalSkill } from './types';

/** The story-kit topics that hold for a page in the chat; the others are about saved stories. */
const KIT_TOPICS = [
	'query-traceability',
	'imports',
	'blocks',
	'controls',
	'bespoke-visuals',
	'maps',
	'map-boundaries',
	'theme',
];

export const inlinePageSkill: InternalSkill = {
	name: 'inline-page',
	description:
		'How an inline page must look and behave in the conversation, the blocks it is built with and a recipe for charts display_chart lacks (waterfall, funnel, heatmap...). Load this before the first page_preview of a chat. Not for stories.',
	body: () => `# Building an inline page

${DESIGN_GUIDE}

## Blocks

${renderStoryKitGuide(KIT_TOPICS)}`,
};

const DESIGN_GUIDE = `An inline page is a figure inside your reply, not a small dashboard. It shares the reply's font, text colour and left and right edges, so it must read as the next paragraph.

## Layout

- No background, card, border, shadow or outer padding around the page or its sections. Kit blocks drop their card here: place them directly, never in a panel of your own.
- One title per visual, the **title** of its Block, naming the measure and the period ("New stars per week, Jun to Dec 2026"). No <h1>, page title, eyebrow or lead paragraph. Add a **description** only when the chart cannot be read without it, in under ten words.
- Findings, caveats and method go in your reply, never in the page.
- Build the least that answers the question: one main visual, with up to four KpiCards above it when totals matter. Put KPIs in a row with \`display: flex; flexWrap: wrap; gap: "12px 40px"\`.
- Keep 24px between sections and 8px inside one. Content sets the height: no 100vh, no height: 100%.
- The page is 320 to ${INLINE_PAGE_WIDTH}px wide: use fluid widths and let rows wrap. Never make part of the page scroll and never set a min-width: when a visual does not fit 320px, show less of it (fewer columns, months instead of weeks, smaller cells). Give charts a fixed height in px, 220 to 280 for the main one.

## Text

- Four styles: 14px titles (the Block's own), 16px sentences, 12px muted labels, 24px KPI figures. Nothing smaller than 12px or larger than 24px.
- Sentence case, no uppercase labels, no emoji, no coloured text. Round to what the reader compares (1.2K, 34%); the tooltip gives the exact value.

## Charts

- Use a kit chart when its types fit. Otherwise use Recharts, as in the recipe below. Never draw a chart with your own <svg>: it has no tooltip and its text scales with the frame.
- **Every mark answers a hover** with its name, exact value and context (running total, share, change). For marks made of HTML, such as heatmap cells or funnel steps, wrap each one in <MarkTooltip>. Never write a tooltip element, hover state or tooltip position yourself.
- Keep the frame quiet: horizontal grid lines only, no axis lines or tick marks, 3 to 5 round values on the y axis, and few x labels (months rather than every week, with minTickGap={32}). No axis title that repeats the Block title.
- One series takes the chart colour the project's rules name, the only case for a hex value, or var(--chart-1) when they name none. Never var(--primary). Another colour must mean something: a loss, the period in question, a target. Totals take var(--muted-foreground).
- Label only the marks that matter, such as the peak, in var(--foreground). Never label every mark.
- Bars are at most 24px wide and lines 2px thick. Show a legend only from two series.
- Add one control when it answers the obvious next question, such as Weekly / Cumulative: nao-chip buttons over useState, above the chart.

## Recipe: a chart the kit lacks

A waterfall. Keep its structure for other shapes and change the marks.

\`\`\`jsx
import { Block, BlockState, formatNumber, TooltipCard, useBlockData } from '@nao/story-kit';
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

const QUERY_ID = 'query_1a2b3c4d';
const formatDate = (day, options) => new Date(day).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });

export default function Page() {
	const source = useBlockData({ queryId: QUERY_ID });
	return (
		<Block kind="chart" queryId={QUERY_ID} title="Net new accounts per week, Jun to Dec 2026">
			<BlockState data={source}>{(rows) => <Waterfall steps={toSteps(rows)} />}</BlockState>
		</Block>
	);
}

function toSteps(rows) {
	let total = 0;
	const steps = rows.map((row) => {
		const change = Number(row.change);
		const start = total;
		total += change;
		return { week: row.week, change, total, range: [start, total] };
	});
	const peak = Math.max(...steps.map((step) => Math.abs(step.change)));
	return steps.map((step) => ({ ...step, label: Math.abs(step.change) === peak ? signed(step.change) : '' }));
}

function Waterfall({ steps }) {
	return (
		<div className="nao-chart" style={{ height: 260 }}>
			<ResponsiveContainer>
				<BarChart data={steps} margin={{ top: 20, right: 0, bottom: 0, left: 0 }}>
					<CartesianGrid vertical={false} />
					<XAxis dataKey="week" axisLine={false} tickLine={false} minTickGap={32} tickFormatter={(week) => formatDate(week, { month: 'short', day: 'numeric' })} />
					<YAxis axisLine={false} tickLine={false} width={40} tickCount={4} tickFormatter={(value) => formatNumber(value, { format: 'compact' })} />
					<Tooltip content={<StepTooltip />} />
					<Bar dataKey="range" maxBarSize={24} radius={3} minPointSize={2} isAnimationActive={false}>
						{steps.map((step) => <Cell key={step.week} fill={step.change < 0 ? 'var(--chart-2)' : 'var(--chart-1)'} />)}
						<LabelList dataKey="label" position="top" fill="var(--foreground)" fontSize={12} />
					</Bar>
				</BarChart>
			</ResponsiveContainer>
		</div>
	);
}

function StepTooltip({ active, payload }) {
	const step = payload?.[0]?.payload;
	if (!active || !step) {
		return null;
	}
	return (
		<TooltipCard
			title={'Week of ' + formatDate(step.week, { month: 'short', day: 'numeric' })}
			rows={{ Change: signed(step.change), 'Running total': formatNumber(step.total) }}
		/>
	);
}

const signed = (value) => (value > 0 ? '+' : '') + formatNumber(value);
\`\`\`

When the marks are HTML, such as the cells of a heatmap, each one carries its tooltip:

\`\`\`jsx
<MarkTooltip key={cell.day} title={formatDate(cell.day, { weekday: 'long', month: 'short', day: 'numeric' })} rows={{ 'New accounts': formatNumber(cell.value) }}>
	<div style={{ height: 24, borderRadius: 3, background: shade(cell.value) }} />
</MarkTooltip>
\`\`\`

## Before page_render

Look at the preview: labels that overlap or are cut, a title said twice, empty bands, text out of line with the left edge. Fix, preview again, then call page_render at once.`;
