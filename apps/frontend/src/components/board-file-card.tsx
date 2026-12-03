import { Link } from '@tanstack/react-router';
import type { StoryPanelDisplayMode } from '@nao/shared/types';

import type { StoryItem } from '@/lib/stories-page';
import DbtIcon from '@/components/icons/dbt.svg';
import {
	AuthorDateLabel,
	GRID_CARD_CLASS,
	GRID_THUMBNAIL_CLASS,
	GridCardFooter,
	LINES_CARD_CLASS,
} from '@/components/item-card';
import { StoryThumbnail } from '@/components/story-thumbnail';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { useActiveStoryTheme } from '@/hooks/use-active-story-theme';
import { formatRelativeDate } from '@/lib/time-ago';

/**
 * A dbt Charts board kept as a file of the project. It is listed with the stories but belongs to its
 * repository, so it opens and nothing else: no move, share, favorite or archive.
 */
export function BoardFileCard({ item, displayMode }: { item: StoryItem; displayMode: StoryPanelDisplayMode }) {
	const storyTheme = useActiveStoryTheme();

	if (displayMode === 'grid') {
		return (
			<div className={GRID_CARD_CLASS}>
				<div className={GRID_THUMBNAIL_CLASS}>
					<StoryThumbnail summary={item.summary} theme={storyTheme} queryData={null} />
				</div>
				<Link {...item.link} className='absolute inset-0 z-[2] flex flex-col justify-end p-2.5'>
					<div className='flex items-end gap-1.5'>
						<GridCardFooter
							title={item.title}
							subtitle={<AuthorDateLabel author={item.author} createdAt={item.updatedAt} />}
						/>
						<BoardFileBadge iconOnly />
					</div>
				</Link>
			</div>
		);
	}

	return (
		<div className={LINES_CARD_CLASS}>
			<Link {...item.link} className='flex items-center gap-3 flex-1 min-w-0'>
				<div className='flex items-center gap-2 flex-1 min-w-0 pl-1.5'>
					<span className='text-sm font-medium truncate'>{item.title}</span>
					<BoardFileBadge />
				</div>
				<div className='hidden md:block w-32 shrink-0 pl-1.5 text-xs text-muted-foreground truncate'>
					{item.author}
				</div>
				<div className='hidden lg:block w-16 shrink-0 pl-1.5 text-xs text-muted-foreground'>—</div>
				<div className='hidden sm:block w-24 shrink-0 pl-1.5 text-xs text-muted-foreground truncate'>
					{formatRelativeDate(item.updatedAt)}
				</div>
			</Link>
			<div className='w-26 shrink-0' />
		</div>
	);
}

function BoardFileBadge({ iconOnly = false }: { iconOnly?: boolean }) {
	return (
		<SimpleTooltip content='dbt Charts board from the project files'>
			<span className='inline-flex shrink-0 items-center gap-1 text-muted-foreground'>
				<DbtIcon className='size-3 text-[#ff694b]' />
				<span className={iconOnly ? 'sr-only' : 'text-[11px] font-medium truncate'}>dbt Charts</span>
			</span>
		</SimpleTooltip>
	);
}
