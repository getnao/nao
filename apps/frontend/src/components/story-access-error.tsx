import { useQueryErrorResetBoundary } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { ArrowRightLeft, Lock, SearchX, TriangleAlert } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { formatLocaleText, useLocale } from '@/contexts/locale.provider';
import { isForbiddenError, isNotFoundError } from '@/lib/trpc-error';

export function StoryRouteError({ error }: { error?: unknown }) {
	const router = useRouter();
	const { reset } = useQueryErrorResetBoundary();
	return (
		<StoryAccessError
			error={error}
			onRetry={() => {
				reset();
				router.invalidate();
			}}
		/>
	);
}

export function StoryAccessError({ error, onRetry }: { error?: unknown; onRetry?: () => void }) {
	const { t } = useLocale();
	const forbidden = isForbiddenError(error);
	const notFound = isNotFoundError(error);

	if (!forbidden && !notFound) {
		return (
			<StoryErrorLayout
				icon={<TriangleAlert className='size-4' aria-hidden />}
				title={t('Something went wrong')}
				description={t("We couldn't load this story. This is likely a temporary problem, so please try again.")}
			>
				{onRetry ? <Button onClick={onRetry}>{t('Try again')}</Button> : null}
				<Button asChild variant='secondary'>
					<Link to='/'>{t('Go home')}</Link>
				</Button>
			</StoryErrorLayout>
		);
	}

	const title = t(forbidden ? "You don't have access to this story" : 'Story not found');
	const description = t(forbidden
		? 'This story has not been shared with you or is unavailable with your current data access.'
		: 'This story may have been deleted or moved.');

	return (
		<StoryErrorLayout
			icon={forbidden ? <Lock className='size-4' aria-hidden /> : <SearchX className='size-4' aria-hidden />}
			title={title}
			description={description}
		>
			<Button asChild variant='secondary'>
				<Link to='/'>{t('Go home')}</Link>
			</Button>
		</StoryErrorLayout>
	);
}

/** A story that left the chat it is opened from, e.g. after its ownership was transferred. */
export function StoryMovedNotice({ ownerName, storyId }: { ownerName: string; storyId: string | null }) {
	const { t } = useLocale();
	return (
		<StoryErrorLayout
			icon={<ArrowRightLeft className='size-4' aria-hidden />}
			title={t('This story is no longer in this chat')}
			description={
				storyId
					? formatLocaleText(t, 'It now belongs to {0}.', [ownerName])
					: formatLocaleText(t, 'It now belongs to {0}. Ask them to share it if you need access.', [ownerName])
			}
		>
			{storyId && (
				<Button asChild variant='secondary'>
					<Link to='/stories/$storyId' params={{ storyId }}>
						{t('Open story')}
					</Link>
				</Button>
			)}
		</StoryErrorLayout>
	);
}

function StoryErrorLayout({
	icon,
	title,
	description,
	children,
}: {
	icon: React.ReactNode;
	title: string;
	description: string;
	children: React.ReactNode;
}) {
	return (
		<div className='flex h-full flex-1 flex-col min-w-0 overflow-hidden justify-center bg-background'>
			<div className='flex flex-1 items-center justify-center p-6'>
				<div className='flex max-w-sm flex-col items-center gap-4 text-center'>
					<div className='flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground'>
						{icon}
					</div>
					<div className='space-y-2'>
						<h1 className='text-lg font-medium tracking-tight'>{title}</h1>
						<p className='text-sm text-muted-foreground'>{description}</p>
					</div>
					<div className='flex items-center gap-2'>{children}</div>
				</div>
			</div>
		</div>
	);
}
