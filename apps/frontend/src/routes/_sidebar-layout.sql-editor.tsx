import { createFileRoute } from '@tanstack/react-router';

import { MobileHeader } from '@/components/mobile-header';
import { SqlWorkbench } from '@/components/sql-editor/sql-workbench';
import { requireSqlEditorAccess } from '@/lib/route-guards';

export const Route = createFileRoute('/_sidebar-layout/sql-editor')({
	beforeLoad: requireSqlEditorAccess,
	component: SqlEditorPage,
});

function SqlEditorPage() {
	return (
		<div className='flex min-w-0 flex-1 flex-col overflow-hidden bg-panel'>
			<MobileHeader />
			<SqlWorkbench />
		</div>
	);
}
