import { computeKpiComparison, KpiCard as ChartKpiCard, sortByDateKey } from '@nao/shared/chart-builder';
import { Block, BlockState } from './block';
import { blockRef, kpiBlockConfig, resolveXKey } from './block-config';
import { isNumericColumn, withNumericValues } from './columns';
import { getStoryNumberLocale, toChartValueFormat } from './format';
import { useBlockData } from './use-block-data';
import type { displayChart } from '@nao/shared/tools';
import type { BlockProps } from './block';
import type { FormatOptions } from './format';
import type { BlockDataSource, Row } from './use-block-data';

export interface KpiCardProps extends BlockProps, BlockDataSource, FormatOptions {
	valueKey?: string;
	xKey?: string;
	comparison?: displayChart.ComparisonMode;
	label?: string;
	valueFormat?: displayChart.ValueFormat;
}

export function KpiCard(props: KpiCardProps) {
	const {
		queryId,
		data,
		sql,
		databaseId,
		filters,
		params,
		valueKey,
		xKey,
		comparison,
		label,
		valueFormat,
		format,
		currency,
		decimals,
		...block
	} = props;
	const source = useBlockData({ queryId, data, sql, databaseId, filters, params });
	const numberLocale = getStoryNumberLocale();
	const resolvedFormat = valueFormat ?? toChartValueFormat({ format, currency, decimals });
	const resolved = source.status === 'ready' ? resolveKeys(source.rows, source.columns, valueKey, xKey) : null;
	const edit =
		resolved && source.status === 'ready'
			? {
					block: blockRef('KpiCard', props),
					config: kpiBlockConfig(
						queryId,
						block.title,
						{ key: resolved.valueKey, label, valueFormat: resolvedFormat },
						resolved.xAxisKey,
						comparison,
					),
					columns: source.columns,
					rows: source.rows,
				}
			: undefined;

	return (
		<Block kind='kpi' queryId={queryId} edit={edit} {...block}>
			<BlockState data={source}>
				{(rows) => {
					if (!resolved) {
						return null;
					}
					const numericRows = inChronologicalOrder(
						withNumericValues(rows, [resolved.valueKey]),
						resolved.xAxisKey,
					);
					return (
						<ChartKpiCard
							value={numericRows[numericRows.length - 1]?.[resolved.valueKey]}
							displayName={label}
							comparison={computeKpiComparison(
								numericRows,
								resolved.xAxisKey,
								resolved.valueKey,
								comparison,
								numberLocale,
							)}
							valueFormat={resolvedFormat}
							numberLocale={numberLocale}
						/>
					);
				}}
			</BlockState>
		</Block>
	);
}

/** The latest period is the last row, whatever order the query returned: rows without a date keep their order. */
function inChronologicalOrder(rows: Row[], xAxisKey: string | undefined): Row[] {
	return xAxisKey ? sortByDateKey(rows, xAxisKey) : rows;
}

/** The axis is resolved first, so a numeric period column such as `year` is never picked as the value. */
function resolveKeys(rows: Row[], columns: string[], valueKey?: string, xKey?: string) {
	const xAxisKey = resolveXKey(rows, columns, xKey);
	const numericColumns = columns.filter((column) => isNumericColumn(rows, column));
	return {
		xAxisKey,
		valueKey: valueKey ?? numericColumns.find((column) => column !== xAxisKey) ?? numericColumns[0] ?? columns[0],
	};
}
