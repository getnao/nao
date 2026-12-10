import { lazy, Suspense } from 'react';
import type { ComponentProps } from 'react';

import type { TableFormatEditDialog } from '@/components/tool-calls/display-table-edit-dialog';

const TableFormatEditDialogComponent = lazy(() =>
	import('@/components/tool-calls/display-table-edit-dialog').then((module) => ({
		default: module.TableFormatEditDialog,
	})),
);

export function LazyTableFormatEditDialog(props: ComponentProps<typeof TableFormatEditDialog>) {
	if (!props.open) {
		return null;
	}
	return (
		<Suspense fallback={null}>
			<TableFormatEditDialogComponent {...props} />
		</Suspense>
	);
}
