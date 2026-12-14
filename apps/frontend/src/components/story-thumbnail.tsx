import { formatChartValue } from '@nao/shared/chart-values';
import { getGridTemplateColumns } from '@nao/shared/story-segments';
import type { ReactNode } from 'react';
import type { StorySummary, SummarySegment } from '@nao/shared/types';
import type { StoryTheme } from '@nao/shared/story-theme';
import type { QueryDataMap } from '@/components/story-embeds';
import { StoryThemeProvider } from '@/components/story-theme-provider';
import { cn } from '@/lib/utils';

export const SHEET_VISUAL = `rounded-[2px]
	 shadow-[-20px_26px_52px_-18px_rgba(17,17,40,0.13),-8px_8px_18px_-10px_rgba(17,17,40,0.06)]
	 dark:shadow-[-14px_18px_34px_-22px_rgba(255,255,255,0.02),-6px_6px_14px_-12px_rgba(255,255,255,0.012)]
`;

export const SHEET_TRANSFORM = 'perspective(400px) rotateX(30deg) rotateY(20deg) rotateZ(-20deg)';

export const SHEET_SURFACE = 'bg-gradient-to-b from-background to-background/90';

export function PaperSheet({
	children,
	className,
	isToolPart = false,
	theme,
}: {
	children: ReactNode;
	className?: string;
	isToolPart?: boolean;
	theme?: StoryTheme | null;
}) {
	return (
		<div className={cn('absolute inset-0', className)}>
			<StoryThemeProvider theme={theme ?? null} className='relative'>
				<div
					className={cn(
						'absolute left-[15%] w-[130%] h-[200%] origin-top-left bg-secondary',
						isToolPart ? 'top-[23%]' : 'top-[27%]',
						SHEET_VISUAL,
					)}
					style={{ transform: SHEET_TRANSFORM }}
				/>
				<div
					className={cn(
						'absolute left-[16%] w-[130%] h-[200%] origin-top-left',
						isToolPart ? 'top-[22%]' : 'top-[26%]',
						SHEET_SURFACE,
						'rounded-[2px]',
						isToolPart ? 'border-t border-r' : 'pr-5',
					)}
					style={{ transform: SHEET_TRANSFORM }}
				>
					<div className='flex flex-col gap-[7px] p-[7%]'>{children}</div>
				</div>
			</StoryThemeProvider>
		</div>
	);
}

export function StoryThumbnail({
	summary,
	className,
	isToolPart = false,
	theme,
	queryData,
}: {
	summary: StorySummary;
	className?: string;
	isToolPart?: boolean;
	theme?: StoryTheme | null;
	queryData?: QueryDataMap | null;
}) {
	const segments = summary.segments.slice(0, 6);

	if (!isToolPart) {
		return (
			<FlatStorySheet className={className} theme={theme}>
				{segments.map((seg, i) => (
					<SegmentSilhouette key={i} segment={seg} variant='flat' queryData={queryData} />
				))}
			</FlatStorySheet>
		);
	}

	return (
		<PaperSheet className={className} isToolPart={isToolPart} theme={theme}>
			{segments.map((seg, i) => (
				<SegmentSilhouette key={i} segment={seg} variant='mini' queryData={queryData} />
			))}
		</PaperSheet>
	);
}

function FlatStorySheet({
	children,
	className,
	theme,
}: {
	children: ReactNode;
	className?: string;
	theme?: StoryTheme | null;
}) {
	return (
		<div className={cn('absolute inset-0 overflow-hidden bg-background', className)}>
			<StoryThemeProvider
				theme={theme ?? null}
				className='relative overflow-hidden bg-background text-foreground'
			>
				<div className='absolute top-0 left-0 flex w-[calc(100%/0.42)] origin-top-left scale-[0.42] flex-col gap-4 bg-background px-6 py-2'>
					{children}
				</div>
			</StoryThemeProvider>
		</div>
	);
}

export function FolderThumbnail({ theme }: { theme?: StoryTheme | null } = {}) {
	return (
		<div className='pointer-events-none absolute inset-0 overflow-hidden'>
			<StoryThemeProvider theme={theme ?? null} className='relative overflow-hidden text-foreground'>
				<div
					className={cn(
						'absolute top-[41%] left-[11%] w-[130%] h-[200%] origin-top-left bg-secondary',
						SHEET_VISUAL,
					)}
					style={{ transform: SHEET_TRANSFORM }}
				>
					<div className='absolute -top-[5%] left-[5%] h-[9%] w-[32%] rounded-t-[3px] bg-secondary' />
				</div>

				<div
					className={cn(
						'pr-5 absolute top-[24%] left-[12%] w-[140%] h-[200%] origin-top-left bg-secondary',
						SHEET_VISUAL,
					)}
					style={{ transform: SHEET_TRANSFORM }}
				/>

				<div
					className={cn(
						'pr-5 absolute top-[23%] left-[13%] w-[140%] h-[200%] origin-top-left',
						SHEET_SURFACE,
						SHEET_VISUAL,
					)}
					style={{ transform: SHEET_TRANSFORM }}
				/>

				<div
					className='absolute top-[40%] left-[12%] w-[50%] h-[200%] origin-top-left rounded-[2px] rounded-b-none bg-sidebar dark:bg-background'
					style={{ transform: SHEET_TRANSFORM }}
				>
					<div
						className='pointer-events-none absolute inset-0 rounded-[2px] rounded-b-none border-t-2 border-r-2 border-primary'
						style={{
							maskImage: 'linear-gradient(to top right, transparent 20%, black 78%)',
							WebkitMaskImage: 'linear-gradient(to top right, transparent 20%, black 78%)',
						}}
					/>
				</div>

				<div
					className='absolute top-[35%] left-[52.5%] w-[70%] h-[200%] origin-top-left rounded-[2px] rounded-tl-none bg-sidebar dark:bg-background'
					style={{ transform: `${SHEET_TRANSFORM} rotateY(-1.5deg)` }}
				>
					<div
						className='pointer-events-none absolute inset-0 rounded-[2px] rounded-tl-none border-t-2 border-primary'
						style={{
							maskImage: 'linear-gradient(to left, transparent 8%, black 70%)',
							WebkitMaskImage: 'linear-gradient(to left, transparent 8%, black 70%)',
						}}
					/>
				</div>
			</StoryThemeProvider>
		</div>
	);
}

type ThumbnailVariant = 'flat' | 'mini';

function SegmentSilhouette({
	segment,
	variant,
	queryData,
}: {
	segment: SummarySegment;
	variant: ThumbnailVariant;
	queryData?: QueryDataMap | null;
}) {
	switch (segment.type) {
		case 'text':
			return <TextBlock content={segment.content} variant={variant} />;
		case 'chart':
			return (
				<MiniChart
					chartType={segment.chartType}
					title={segment.title}
					kpiCount={segment.kpiCount}
					colors={segment.colors}
					variant={variant}
					queryId={segment.queryId}
					series={segment.series}
					queryData={queryData}
				/>
			);
		case 'table':
			return <MiniTable title={segment.title} variant={variant} />;
		case 'map':
			return <MiniMap title={segment.title} color={segment.color} variant={variant} />;
		case 'grid':
			return (
				<GridSilhouette
					cols={segment.cols}
					widths={segment.widths}
					children={segment.children}
					variant={variant}
					queryData={queryData}
				/>
			);
	}
}

function TextBlock({ content, variant }: { content: string; variant: ThumbnailVariant }) {
	const lines = content
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0);

	return (
		<div className='min-h-0 overflow-hidden'>
			<div className='flex min-h-0 flex-col'>{renderMarkdownPreview(lines, variant)}</div>
		</div>
	);
}

function renderMarkdownPreview(lines: string[], variant: ThumbnailVariant): ReactNode[] {
	const nodes: ReactNode[] = [];
	for (let i = 0; i < lines.length && nodes.length < 5; i++) {
		const line = lines[i];
		const nextLine = lines[i + 1];

		if (isMarkdownTableStart(line, nextLine)) {
			const tableLines = [line];
			i += 2;
			while (i < lines.length && isMarkdownTableRow(lines[i])) {
				tableLines.push(lines[i]);
				i++;
			}
			i--;
			nodes.push(<MarkdownTablePreview key={i} lines={tableLines} variant={variant} />);
			continue;
		}

		const node = renderMarkdownLine(line, variant, i);
		if (node) {
			nodes.push(node);
		}
	}
	return nodes;
}

function renderMarkdownLine(line: string, variant: ThumbnailVariant, key: number): ReactNode {
	const headingMatch = line.match(/^(#{1,3})\s+(.*)/);
	if (headingMatch) {
		const level = headingMatch[1].length;
		return (
			<span
				key={key}
				className={cn(
					'truncate font-semibold leading-tight text-foreground/85',
					variant === 'flat' && level === 1 && 'mb-1 text-[15px]',
					variant === 'flat' && level === 2 && 'mb-1 text-[13px]',
					variant === 'flat' && level === 3 && 'text-[12px]',
					variant === 'mini' && level === 1 && 'text-[5.75px] mb-px',
					variant === 'mini' && level === 2 && 'text-[5.25px] mb-px',
					variant === 'mini' && level === 3 && 'text-[4.75px]',
				)}
			>
				{headingMatch[2]}
			</span>
		);
	}

	if (/^-{3,}$/.test(line)) {
		return (
			<div
				key={key}
				className={cn(variant === 'flat' ? 'my-2 h-px bg-foreground/25' : 'my-[0.5px] h-px bg-foreground/12')}
			/>
		);
	}

	const bulletMatch = line.match(/^[-*]\s+(.+)/);
	if (bulletMatch) {
		return (
			<span key={key} className={cn('flex min-w-0 items-start gap-1.5 text-foreground/65', textSize(variant))}>
				<span
					className={cn(
						'shrink-0 rounded-full bg-foreground/45',
						variant === 'flat' ? 'mt-[6px] size-[2.5px]' : 'mt-[2.5px] size-[1.25px]',
					)}
				/>
				<span className='min-w-0 truncate'>
					<InlineMarkdown text={bulletMatch[1]} />
				</span>
			</span>
		);
	}

	return (
		<span key={key} className={cn('truncate text-foreground/65', textSize(variant))}>
			<InlineMarkdown text={line} />
		</span>
	);
}

function textSize(variant: ThumbnailVariant): string {
	return variant === 'flat' ? 'text-[11.5px] leading-[15px]' : 'text-[4.75px] leading-[1.2]';
}

function MarkdownTablePreview({ lines, variant }: { lines: string[]; variant: ThumbnailVariant }) {
	const rows = lines.map(splitTableCells).filter((row) => row.length > 0);
	const [header, ...body] = rows;
	const visibleBody = body.slice(0, variant === 'flat' ? 3 : 2);

	return (
		<div
			className={cn(
				'overflow-hidden rounded-[4px] ring-1 ring-foreground/8',
				variant === 'flat' ? 'my-2' : 'my-px',
			)}
		>
			<div className='flex bg-foreground/6'>
				{header.slice(0, 3).map((cell, i) => (
					<span
						key={i}
						className={cn('flex-1 truncate px-1 font-medium text-foreground/75', textSize(variant))}
					>
						<InlineMarkdown text={cell} />
					</span>
				))}
			</div>
			{visibleBody.map((row, i) => (
				<div key={i} className={cn('flex', i % 2 === 1 && 'bg-foreground/[0.025]')}>
					{row.slice(0, 3).map((cell, j) => (
						<span key={j} className={cn('flex-1 truncate px-1 text-foreground/60', textSize(variant))}>
							<InlineMarkdown text={cell} />
						</span>
					))}
				</div>
			))}
		</div>
	);
}

function isMarkdownTableStart(line: string, nextLine: string | undefined): nextLine is string {
	return isMarkdownTableRow(line) && nextLine !== undefined && isMarkdownTableSeparator(nextLine);
}

function isMarkdownTableRow(line: string): boolean {
	return line.includes('|') && /^\|?.+\|.+\|?$/.test(line);
}

function isMarkdownTableSeparator(line: string): boolean {
	return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line);
}

function splitTableCells(line: string): string[] {
	return line
		.replace(/^\|/, '')
		.replace(/\|$/, '')
		.split('|')
		.map((cell) => cell.trim());
}

function InlineMarkdown({ text }: { text: string }) {
	const parts = text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
	return (
		<>
			{parts.map((part, i) =>
				part.startsWith('**') && part.endsWith('**') ? (
					<strong key={i} className='font-medium text-foreground/80'>
						{part.slice(2, -2)}
					</strong>
				) : (
					part
				),
			)}
		</>
	);
}

const KPI_COLOR = 'bg-primary/50';
const DEFAULT_CHART_COLORS = Array.from({ length: 11 }, (_, i) => `var(--chart-${i + 1})`);

type KpiPreviewValue = {
	label: string;
	value: string;
};

type KpiPreviewSeries = NonNullable<Extract<SummarySegment, { type: 'chart' }>['series']>;

function KpiSilhouette({
	count,
	colors,
	values,
	variant,
}: {
	count: number;
	colors: string[];
	values: KpiPreviewValue[] | null;
	variant: ThumbnailVariant;
}) {
	if (values && values.length > 0) {
		const visibleValues = values.slice(0, Math.min(Math.max(count, 1), 4));
		if (variant === 'flat') {
			return (
				<div className='flex w-full flex-wrap justify-start'>
					{visibleValues.map((item, i) => (
						<div key={`${item.label}-${i}`} className='w-[104px] min-w-0'>
							<div className='flex items-center'>
								<div className='truncate text-[8px] leading-[9px] tracking-wide text-foreground/70'>
									{item.label}
								</div>
							</div>
							<div className='truncate text-[12px] leading-[13px] font-semibold tabular-nums text-foreground'>
								{item.value}
							</div>
						</div>
					))}
				</div>
			);
		}

		return (
			<div className={cn('grid', visibleValues.length > 1 ? 'grid-cols-2' : 'grid-cols-1', 'gap-[2px]')}>
				{visibleValues.map((item, i) => (
					<div key={`${item.label}-${i}`} className='min-w-0'>
						<div className='truncate text-[3.75px] leading-[1.1] text-foreground/55'>{item.label}</div>
						<div className='truncate text-[5px] leading-[1.05] font-semibold tabular-nums text-foreground'>
							{item.value}
						</div>
					</div>
				))}
			</div>
		);
	}

	const cards = Math.min(Math.max(count, 1), 4);
	if (variant === 'flat') {
		return (
			<div className='flex w-full flex-wrap justify-start'>
				{Array.from({ length: cards }).map((_, i) => (
					<div key={i} className='flex w-[104px] min-w-0 flex-col gap-2'>
						<div
							className={cn('h-1 w-[72px] rounded-full', colors.length === 0 && KPI_COLOR)}
							style={{ backgroundColor: colorAt(colors, i) }}
						/>
					</div>
				))}
			</div>
		);
	}

	return (
		<div className='flex gap-[9%]'>
			{Array.from({ length: cards }).map((_, i) => (
				<div key={i} className='flex w-[18%] flex-col gap-[5px]'>
					<div
						className={cn('h-[3px] w-full rounded-[2px]', colors.length === 0 && KPI_COLOR)}
						style={{ backgroundColor: colorAt(colors, i) }}
					/>
				</div>
			))}
		</div>
	);
}

function MiniChart({
	chartType,
	title,
	kpiCount,
	colors = [],
	variant,
	queryId,
	series,
	queryData,
}: {
	chartType: string;
	title: string;
	kpiCount?: number;
	colors?: string[];
	variant: ThumbnailVariant;
	queryId?: string;
	series?: KpiPreviewSeries;
	queryData?: QueryDataMap | null;
}) {
	const kpiValues = chartType === 'kpi_card' ? getKpiPreviewValues({ queryData, queryId, series }) : null;

	return (
		<PreviewBlock title={chartType === 'kpi_card' ? '' : title} variant={variant}>
			{chartType === 'kpi_card' ? (
				<KpiSilhouette count={kpiCount ?? 1} colors={colors} values={kpiValues} variant={variant} />
			) : (
				<StaticChartThumbnail chartType={chartType} colors={colors} variant={variant} />
			)}
		</PreviewBlock>
	);
}

function getKpiPreviewValues({
	queryData,
	queryId,
	series,
}: {
	queryData?: QueryDataMap | null;
	queryId?: string;
	series?: KpiPreviewSeries;
}): KpiPreviewValue[] | null {
	if (!queryData || !queryId || !series || series.length === 0) {
		return null;
	}
	const latestRow = queryData[queryId]?.data.at(-1);
	if (!latestRow) {
		return null;
	}
	const values = series.flatMap((item) => {
		const label = item.label ?? item.dataKey;
		const rawValue = latestRow[item.dataKey];
		if (typeof rawValue === 'number') {
			return [{ label, value: formatChartValue(rawValue, item.valueFormat, { compact: true }) }];
		}
		if (typeof rawValue === 'string' && rawValue.trim() !== '') {
			return [{ label, value: rawValue }];
		}
		return [];
	});
	return values.length > 0 ? values : null;
}

function PreviewBlock({ title, children, variant }: { title: string; children: ReactNode; variant: ThumbnailVariant }) {
	return (
		<div
			className={cn('min-h-0 overflow-hidden border-solid bg-card', variant === 'flat' ? 'p-3' : 'p-[3px]')}
			style={{
				borderColor: 'var(--border)',
				borderRadius: thumbnailBlockRadius(variant),
				borderWidth: 'var(--story-block-border-width, 0px)',
			}}
		>
			{title && (
				<span
					className={cn(
						'block truncate font-medium text-foreground/70',
						variant === 'flat' ? 'mb-2 text-[12px]' : 'mb-0.5 text-[5px]',
					)}
				>
					{title}
				</span>
			)}
			{children}
		</div>
	);
}

function thumbnailBlockRadius(variant: ThumbnailVariant): string {
	const scale = variant === 'flat' ? 0.5 : 0.25;
	return `calc(var(--story-block-radius, var(--radius)) * ${scale})`;
}

function colorAt(colors: string[], index: number): string {
	return colors[index % colors.length] ?? DEFAULT_CHART_COLORS[index % DEFAULT_CHART_COLORS.length];
}

const BAR_SERIES = [
	[18, 32, 24, 46, 38, 55],
	[12, 18, 28, 24, 34, 30],
	[8, 14, 11, 19, 16, 22],
] as const;

const PIE_SLICES = [42, 28, 18, 12] as const;

const SCATTER_POINTS = [
	[16, 62],
	[28, 44],
	[36, 52],
	[48, 30],
	[60, 42],
	[72, 22],
	[84, 34],
	[94, 16],
	[104, 24],
] as const;

function StaticChartThumbnail({
	chartType,
	colors,
	variant,
}: {
	chartType: string;
	colors: string[];
	variant: ThumbnailVariant;
}) {
	const heightClass = variant === 'flat' ? 'h-[150px]' : 'h-[40px]';
	const isCentered = chartType === 'pie' || chartType === 'donut' || chartType === 'radar';

	return (
		<svg
			aria-hidden
			viewBox={isCentered ? '0 0 100 100' : '0 0 120 72'}
			preserveAspectRatio={isCentered ? 'xMidYMid meet' : 'none'}
			className={cn('pointer-events-none block w-full', heightClass)}
		>
			{renderStaticChartBody(chartType, colors)}
		</svg>
	);
}

function renderStaticChartBody(chartType: string, colors: string[]): ReactNode {
	if (chartType === 'pie' || chartType === 'donut') {
		return renderPieThumbnail(colors, chartType === 'donut');
	}
	if (chartType === 'radar') {
		return renderRadarThumbnail(colors);
	}
	if (chartType === 'scatter') {
		return renderScatterThumbnail(colors);
	}
	if (chartType === 'horizontal_bar' || chartType === 'horizontal_bar_100') {
		return renderHorizontalBars(colors, chartType === 'horizontal_bar_100');
	}
	if (chartType === 'line') {
		return renderLineThumbnail(colors);
	}
	if (chartType === 'area' || chartType === 'stacked_area' || chartType === 'stacked_area_100') {
		return renderAreaThumbnail(colors, chartType);
	}
	if (chartType === 'mixed') {
		return renderMixedThumbnail(colors);
	}
	if (chartType === 'stacked_bar' || chartType === 'stacked_bar_100') {
		return renderStackedBars(colors, chartType === 'stacked_bar_100');
	}
	return renderBars(colors);
}

function renderBars(colors: string[]): ReactNode {
	const values = BAR_SERIES[0];
	const fill = colorAt(colors, 0);
	const slotWidth = 120 / values.length;
	const barWidth = slotWidth * 0.62;
	return values.map((value, index) => {
		const height = (value / 60) * 66;
		return (
			<rect
				key={index}
				x={index * slotWidth + (slotWidth - barWidth) / 2}
				y={70 - height}
				width={barWidth}
				height={height}
				rx={2}
				fill={fill}
			/>
		);
	});
}

function renderStackedBars(colors: string[], percent: boolean): ReactNode {
	const seriesCount = Math.min(Math.max(colors.length, 2), 3);
	const pointCount = BAR_SERIES[0].length;
	const slotWidth = 120 / pointCount;
	const barWidth = slotWidth * 0.62;
	const maxTotal = percent ? 1 : 108;

	return Array.from({ length: pointCount }, (_, index) => {
		const rawTotal = Array.from({ length: seriesCount }, (__, s) => BAR_SERIES[s][index]).reduce(
			(a, b) => a + b,
			0,
		);
		let currentTop = 70;
		return Array.from({ length: seriesCount }, (__, seriesIndex) => {
			const ratio = percent
				? BAR_SERIES[seriesIndex][index] / rawTotal
				: BAR_SERIES[seriesIndex][index] / maxTotal;
			const segmentHeight = ratio * 64;
			currentTop -= segmentHeight;
			return (
				<rect
					key={`${index}-${seriesIndex}`}
					x={index * slotWidth + (slotWidth - barWidth) / 2}
					y={currentTop}
					width={barWidth}
					height={Math.max(segmentHeight - 0.5, 0.5)}
					rx={seriesIndex === seriesCount - 1 ? 1.5 : 0}
					fill={colorAt(colors, seriesIndex)}
				/>
			);
		});
	});
}

function renderHorizontalBars(colors: string[], percent: boolean): ReactNode {
	const seriesCount = percent ? Math.min(Math.max(colors.length, 2), 3) : 1;
	const rowCount = 4;
	const slotHeight = 72 / rowCount;
	const barHeight = slotHeight * 0.58;

	return Array.from({ length: rowCount }, (_, rowIndex) => {
		const rawTotal = Array.from({ length: seriesCount }, (__, s) => BAR_SERIES[s][rowIndex + 1]).reduce(
			(a, b) => a + b,
			0,
		);
		let offsetX = 2;
		return Array.from({ length: seriesCount }, (__, seriesIndex) => {
			const value = BAR_SERIES[seriesIndex][rowIndex + 1];
			const width = percent ? (value / rawTotal) * 114 : (value / 56) * 114;
			const rect = (
				<rect
					key={`${rowIndex}-${seriesIndex}`}
					x={offsetX}
					y={rowIndex * slotHeight + (slotHeight - barHeight) / 2}
					width={Math.max(width - 0.5, 1)}
					height={barHeight}
					rx={1.5}
					fill={colorAt(colors, seriesIndex)}
				/>
			);
			offsetX += width;
			return rect;
		});
	});
}

function renderLineThumbnail(colors: string[]): ReactNode {
	const values = BAR_SERIES[0];
	const step = 112 / (values.length - 1);
	const points = values.map((value, index) => `${4 + index * step},${68 - (value / 60) * 60}`).join(' ');
	return (
		<polyline
			points={points}
			fill='none'
			stroke={colorAt(colors, 0)}
			strokeWidth={2.5}
			strokeLinecap='round'
			strokeLinejoin='round'
		/>
	);
}

function renderAreaThumbnail(colors: string[], chartType: string): ReactNode {
	const isStacked = chartType === 'stacked_area' || chartType === 'stacked_area_100';
	const isPercent = chartType === 'stacked_area_100';
	const seriesCount = isStacked ? Math.min(Math.max(colors.length, 2), 3) : 1;
	const pointCount = BAR_SERIES[0].length;
	const step = 116 / (pointCount - 1);
	const maxTotal = isPercent ? 1 : 108;

	const layers: ReactNode[] = [];
	const cumulative = Array.from({ length: pointCount }, () => 0);
	const totals = Array.from({ length: pointCount }, (_, idx) =>
		Array.from({ length: seriesCount }, (__, s) => BAR_SERIES[s][idx]).reduce((a, b) => a + b, 0),
	);

	for (let s = 0; s < seriesCount; s++) {
		const lowerY = cumulative.map((v) => 70 - v * 64);
		for (let i = 0; i < pointCount; i++) {
			const delta = isPercent ? BAR_SERIES[s][i] / totals[i] : BAR_SERIES[s][i] / (isStacked ? maxTotal : 60);
			cumulative[i] += delta;
		}
		const upperY = cumulative.map((v) => 70 - v * 64);
		const topPath = upperY.map((y, i) => `${i === 0 ? 'M' : 'L'}${2 + i * step} ${y}`).join(' ');
		const bottomPath = lowerY
			.map((y, i) => `L${2 + i * step} ${y}`)
			.reverse()
			.join(' ');
		const stroke = colorAt(colors, s);
		layers.push(
			<g key={s}>
				<path d={`${topPath} ${bottomPath} Z`} fill={stroke} fillOpacity={0.28} />
				<path
					d={topPath}
					fill='none'
					stroke={stroke}
					strokeWidth={2}
					strokeLinecap='round'
					strokeLinejoin='round'
				/>
			</g>,
		);
	}
	return layers;
}

function renderMixedThumbnail(colors: string[]): ReactNode {
	const lineValues = BAR_SERIES[1];
	const step = 120 / lineValues.length;
	const linePoints = lineValues
		.map((value, index) => `${index * step + step / 2},${66 - (value / 42) * 56}`)
		.join(' ');
	return (
		<>
			{renderBars([colorAt(colors, 0)])}
			<polyline
				points={linePoints}
				fill='none'
				stroke={colorAt(colors, 1)}
				strokeWidth={2.5}
				strokeLinecap='round'
				strokeLinejoin='round'
			/>
		</>
	);
}

function renderPieThumbnail(colors: string[], isDonut: boolean): ReactNode {
	const total = PIE_SLICES.reduce((sum, value) => sum + value, 0);
	const cx = 50;
	const cy = 50;
	const radius = 42;
	let startAngle = -Math.PI / 2;

	return (
		<>
			{PIE_SLICES.map((value, index) => {
				const sliceAngle = (value / total) * Math.PI * 2;
				const endAngle = startAngle + sliceAngle;
				const x1 = cx + radius * Math.cos(startAngle);
				const y1 = cy + radius * Math.sin(startAngle);
				const x2 = cx + radius * Math.cos(endAngle);
				const y2 = cy + radius * Math.sin(endAngle);
				const largeArc = sliceAngle > Math.PI ? 1 : 0;
				const d = `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`;
				startAngle = endAngle;
				return (
					<path
						key={index}
						d={d}
						fill={colorAt(colors, index)}
						stroke='var(--background)'
						strokeWidth={1.5}
					/>
				);
			})}
			{isDonut && <circle cx={cx} cy={cy} r={22} fill='var(--background)' />}
		</>
	);
}

function renderScatterThumbnail(colors: string[]): ReactNode {
	return SCATTER_POINTS.map(([cx, cy], index) => (
		<circle key={index} cx={cx} cy={cy} r={4} fill={colorAt(colors, index % Math.max(colors.length, 1))} />
	));
}

function renderRadarThumbnail(colors: string[]): ReactNode {
	const stroke = colorAt(colors, 0);
	return (
		<>
			<polygon
				points='50,12 86,38 72,82 28,82 14,38'
				fill='none'
				stroke='var(--foreground)'
				strokeOpacity={0.12}
				strokeWidth={1}
			/>
			<polygon
				points='50,22 76,42 64,74 34,70 24,44'
				fill={stroke}
				fillOpacity={0.28}
				stroke={stroke}
				strokeWidth={2}
			/>
		</>
	);
}

function MiniTable({ title, variant }: { title: string; variant: ThumbnailVariant }) {
	return (
		<PreviewBlock title={title} variant={variant}>
			<TableSilhouette variant={variant} />
		</PreviewBlock>
	);
}

function TableSilhouette({ variant }: { variant: ThumbnailVariant }) {
	const rows = variant === 'flat' ? [0, 1, 2, 3, 4, 5] : [0, 1, 2];

	return (
		<div className='overflow-hidden rounded-[4px] ring-1 ring-foreground/8'>
			<div className={cn(variant === 'flat' ? 'h-6' : 'h-[5px]', 'bg-current opacity-50 text-primary')} />
			{rows.map((i) => (
				<div key={i} className={cn('flex gap-px', i % 2 === 1 && 'bg-foreground/[0.025]')}>
					<div className={cn('flex-1 bg-foreground/8', variant === 'flat' ? 'h-5' : 'h-[4px]')} />
					<div className='w-px bg-foreground/6' />
					<div className={cn('flex-1 bg-foreground/5', variant === 'flat' ? 'h-5' : 'h-[4px]')} />
					<div className='w-px bg-foreground/6' />
					<div className={cn('flex-1 bg-foreground/8', variant === 'flat' ? 'h-5' : 'h-[4px]')} />
				</div>
			))}
		</div>
	);
}

function MiniMap({ title, color, variant }: { title: string; color?: string; variant: ThumbnailVariant }) {
	return (
		<PreviewBlock title={title} variant={variant}>
			<MapSilhouette color={color} variant={variant} />
		</PreviewBlock>
	);
}

function MapSilhouette({ color = 'var(--chart-1)', variant }: { color?: string; variant: ThumbnailVariant }) {
	return (
		<div className='overflow-hidden rounded-[4px]'>
			<svg
				viewBox='0 0 60 36'
				width='100%'
				height='100%'
				className={cn('block', variant === 'flat' ? 'h-[150px]' : 'h-[26px]')}
				style={{ color }}
			>
				<rect x='0' y='0' width='60' height='36' rx='4px' fill='currentColor' opacity={0.06} />
				<path
					d='M0 11L16 6L30 11L44 5L60 10'
					fill='none'
					stroke='var(--foreground)'
					strokeOpacity={0.1}
					strokeWidth='1'
				/>
				<path
					d='M0 24L14 20L28 25L42 19L60 24'
					fill='none'
					stroke='var(--foreground)'
					strokeOpacity={0.1}
					strokeWidth='1'
				/>
				<path
					d='M20 0L24 12L18 22L23 36'
					fill='none'
					stroke='var(--foreground)'
					strokeOpacity={0.1}
					strokeWidth='1'
				/>
				<path
					d='M42 0L38 14L44 24L40 36'
					fill='none'
					stroke='var(--foreground)'
					strokeOpacity={0.1}
					strokeWidth='1'
				/>
				<MapPin cx={19} cy={14} />
				<MapPin cx={38} cy={22} />
				<MapPin cx={47} cy={11} />
			</svg>
		</div>
	);
}

function MapPin({ cx, cy }: { cx: number; cy: number }) {
	return (
		<path
			d={`M${cx} ${cy - 4.2}C${cx - 1.56} ${cy - 4.2} ${cx - 2.64} ${cy - 3.12} ${cx - 2.64} ${cy - 1.68}C${cx - 2.64} ${cy - 0.12} ${cx} ${cy + 1.8} ${cx} ${cy + 1.8}C${cx} ${cy + 1.8} ${cx + 2.64} ${cy - 0.12} ${cx + 2.64} ${cy - 1.68}C${cx + 2.64} ${cy - 3.12} ${cx + 1.56} ${cy - 4.2} ${cx} ${cy - 4.2}Z`}
			fill='currentColor'
			opacity={0.85}
		/>
	);
}

function GridSilhouette({
	cols,
	widths,
	children,
	variant,
	queryData,
}: {
	cols: number;
	widths: number[] | null;
	children: SummarySegment[];
	variant: ThumbnailVariant;
	queryData?: QueryDataMap | null;
}) {
	const gridCols = Math.min(cols, 3);
	const gridTemplateColumns = widths !== null ? getGridTemplateColumns(widths) : `repeat(${gridCols}, 1fr)`;
	const visibleChildren = widths !== null ? children.slice(0, widths.length * 2) : children.slice(0, gridCols * 2);

	return (
		<div className={cn('grid', variant === 'flat' ? 'gap-4' : 'gap-[5px]')} style={{ gridTemplateColumns }}>
			{visibleChildren.map((child, i) => (
				<SegmentSilhouette key={i} segment={child} variant={variant} queryData={queryData} />
			))}
		</div>
	);
}
