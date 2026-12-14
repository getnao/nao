import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';

import { LiveBoard } from '@/components/dbt-charts-board';
import DbtIcon from '@/components/icons/dbt.svg';
import { trpc } from '@/main';

export const Route = createFileRoute('/_sidebar-layout/stories/board')({
	validateSearch: (search: Record<string, unknown>): { path: string } => ({
		path: typeof search.path === 'string' ? search.path : '',
	}),
	component: BoardFilePage,
});

/** A dbt Charts board kept as a file of the project, rendered from that file each time it is opened. */
function BoardFilePage() {
	const { path } = Route.useSearch();
	const boardFiles = useQuery(trpc.dbtCharts.listBoardFiles.queryOptions());
	const title = boardFiles.data?.find((board) => board.path === path)?.title ?? path;

	return (
		<div className='flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-background'>
			<header className='flex items-center gap-2 border-b bg-background px-4 py-2.5 md:px-6'>
				<Link
					to='/stories'
					search={{ folderId: null }}
					aria-label='Back to stories'
					className='text-muted-foreground hover:text-foreground'
				>
					<ArrowLeft className='size-4' />
				</Link>
				<DbtIcon className='size-4 shrink-0 text-[#ff694b]' />
				<h1 className='truncate text-base font-medium'>{title}</h1>
				<span className='hidden truncate text-sm text-muted-foreground sm:inline'>{path}</span>
			</header>
			<div className='min-h-0 flex-1 overflow-y-auto px-4 md:px-6'>
				<LiveBoard key={path} source={{ path }} />
			</div>
		</div>
	);
}
