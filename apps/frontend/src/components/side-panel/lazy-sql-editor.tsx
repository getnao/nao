import { lazy, Suspense } from 'react';
import type { ComponentProps } from 'react';
import type { SemanticQuerySidePanelContent } from '@/components/side-panel/semantic-query-editor';
import type { SidePanelContent, SqlQueryEditor } from '@/components/side-panel/sql-editor';

import { Spinner } from '@/components/ui/spinner';

const SqlEditorPanelComponent = lazy(() =>
	import('@/components/side-panel/sql-editor').then((module) => ({ default: module.SidePanelContent })),
);

const SqlQueryEditorComponent = lazy(() =>
	import('@/components/side-panel/sql-editor').then((module) => ({ default: module.SqlQueryEditor })),
);

const SemanticQueryPanelComponent = lazy(() =>
	import('@/components/side-panel/semantic-query-editor').then((module) => ({
		default: module.SemanticQuerySidePanelContent,
	})),
);

export function LazySqlEditorPanel(props: ComponentProps<typeof SidePanelContent>) {
	return (
		<Suspense fallback={<PanelLoadingFallback />}>
			<SqlEditorPanelComponent {...props} />
		</Suspense>
	);
}

export function LazySqlQueryEditor(props: ComponentProps<typeof SqlQueryEditor>) {
	return (
		<Suspense fallback={<PanelLoadingFallback />}>
			<SqlQueryEditorComponent {...props} />
		</Suspense>
	);
}

export function LazySemanticQueryPanel(props: ComponentProps<typeof SemanticQuerySidePanelContent>) {
	return (
		<Suspense fallback={<PanelLoadingFallback />}>
			<SemanticQueryPanelComponent {...props} />
		</Suspense>
	);
}

function PanelLoadingFallback() {
	return (
		<div className='flex h-full flex-1 items-center justify-center bg-background'>
			<Spinner />
		</div>
	);
}
