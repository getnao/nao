import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { CustomRendererProps } from 'streamdown';

import { Skeleton } from '@/components/ui/skeleton';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useActiveProjectId } from '@/lib/active-project';
import { cn } from '@/lib/utils';
import { trpcClient } from '@/main';

type BoardVariables = Record<string, unknown>;

/** A board is either its YAML or the path, in the project, of the file that holds it. */
type BoardSource = { board: string } | { path: string };

export const BOARD_QUERY_KEY = 'dbt-charts-board';

const EDIT_SETTLE_DELAY_MS = 400;
const INITIAL_HEIGHT = 480;
const HEIGHT_MESSAGE = 'nao-board-height';
const VARIABLE_CHANGE_MESSAGE = 'dbt-variable-change';

/** The page is self-contained, so its frame may neither load nor send anything; it only reports its height. */
const FRAME_HEAD = [
	`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:">`,
	`<script>addEventListener('load', () => new ResizeObserver(() => parent.postMessage({ type: '${HEIGHT_MESSAGE}', height: document.body.scrollHeight }, '*')).observe(document.body))</script>`,
].join('');

/** A dbt Charts board fenced in markdown, rendered once its author stops writing it. */
export default function DbtChartsBoard({ code, isIncomplete }: CustomRendererProps) {
	const board = useDebouncedValue(code, EDIT_SETTLE_DELAY_MS);

	return <LiveBoard source={{ board }} isSettled={!isIncomplete && board === code} written={code} />;
}

/**
 * The backend renders the page of the board with the data access of the person reading it, and renders it
 * again when they change one of its controls. A board file is read again each time it is opened, as its
 * repository may have changed it.
 */
export function LiveBoard({
	source,
	isSettled = true,
	written,
}: {
	source: BoardSource;
	isSettled?: boolean;
	written?: string;
}) {
	const [variables, setVariables] = useState<BoardVariables>({});
	const [height, setHeight] = useState(INITIAL_HEIGHT);
	const frameRef = useRef<HTMLIFrameElement>(null);

	const projectId = useActiveProjectId();
	const rendered = useQuery({
		queryKey: [BOARD_QUERY_KEY, projectId, source, variables],
		queryFn: () => trpcClient.dbtCharts.render.mutate({ ...source, variables }),
		enabled: isSettled,
		refetchOnMount: 'path' in source ? 'always' : true,
		placeholderData: (previous, previousQuery) => {
			return previousQuery?.queryKey[1] === projectId ? previous : undefined;
		},
	});

	useEffect(() => {
		const handleFrameMessage = (event: MessageEvent) => {
			if (event.source !== frameRef.current?.contentWindow) {
				return;
			}
			if (event.data?.type === VARIABLE_CHANGE_MESSAGE) {
				setVariables(event.data.variables ?? {});
			} else if (event.data?.type === HEIGHT_MESSAGE && event.data.height > 0) {
				setHeight(event.data.height);
			}
		};
		window.addEventListener('message', handleFrameMessage);
		return () => window.removeEventListener('message', handleFrameMessage);
	}, []);

	if (rendered.isError) {
		return <UnrenderedBoard reasons={[rendered.error.message]} written={written} />;
	}
	if (!rendered.data) {
		return <Skeleton className='my-4 h-80 w-full' />;
	}
	if (rendered.data.output === null) {
		return <UnrenderedBoard reasons={rendered.data.errors} written={written} />;
	}
	return (
		<iframe
			ref={frameRef}
			title='dbt Charts board'
			sandbox='allow-scripts'
			srcDoc={rendered.data.output.replace('<head>', `<head>${FRAME_HEAD}`)}
			style={{ height }}
			className={cn('my-4 w-full rounded-lg border bg-white', rendered.isPlaceholderData && 'opacity-60')}
		/>
	);
}

function UnrenderedBoard({ reasons, written }: { reasons: string[]; written?: string }) {
	return (
		<div className='my-4 flex flex-col gap-2'>
			<div className='rounded-md bg-destructive/10 p-3 text-sm whitespace-pre-wrap text-destructive'>
				{reasons.join('\n')}
			</div>
			{written && <pre className='overflow-x-auto rounded-md bg-muted p-3 text-xs'>{written}</pre>}
		</div>
	);
}
