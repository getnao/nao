import { lazy, Suspense, useState } from 'react';
import type { ComponentType } from 'react';

export const LazyTableFormatEditDialog = lazyDialog(() =>
	import('@/components/tool-calls/display-table-edit-dialog').then((module) => module.TableFormatEditDialog),
);

export const LazyChartConfigEditDialog = lazyDialog(() =>
	import('@/components/tool-calls/display-chart-edit-dialog').then((module) => module.ChartConfigEditDialog),
);

export const LazyDisplayChartEditDialog = lazyDialog(() =>
	import('@/components/tool-calls/display-chart-edit-dialog').then((module) => module.DisplayChartEditDialog),
);

/** Loads the dialog on its first opening, then keeps it mounted so that it animates out when closed. */
function lazyDialog<Props extends { open: boolean }>(load: () => Promise<ComponentType<Props>>) {
	const LoadedDialog = lazy(async () => ({ default: await load() }));
	return function LazyDialog(props: Props) {
		const hasOpened = useHasOpened(props.open);
		if (!hasOpened) {
			return null;
		}
		return (
			<Suspense fallback={null}>
				<LoadedDialog {...props} />
			</Suspense>
		);
	};
}

function useHasOpened(open: boolean): boolean {
	const [hasOpened, setHasOpened] = useState(open);
	if (open && !hasOpened) {
		setHasOpened(true);
	}
	return hasOpened || open;
}
