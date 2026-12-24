import { DEFAULT_COLORS } from '@nao/shared';

import { resolveCssVariableColorHex } from '@/lib/css-color';

export function resolveChartPaletteHexes(element?: HTMLElement | null): string[] {
	return DEFAULT_COLORS.map((fallback, index) =>
		resolveCssVariableColorHex(`--chart-${index + 1}`, fallback, element),
	);
}
