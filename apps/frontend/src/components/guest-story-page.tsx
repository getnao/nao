import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import type { DateFormatSettings } from '@nao/shared/date';
import type { StoryMapBoundary } from '@nao/shared/story-app';
import type { StoryThemePair } from '@nao/shared/story-theme';

import type { CustomStoryDataSource, StoryLinkAccess } from '@/components/custom-story/story-data-options';
import type { QueryDataMap } from '@/components/story-embeds';
import { CustomStoryBody } from '@/components/custom-story/custom-story-body';
import { McpAppHeader } from '@/components/mcp-app/mcp-app-header';
import { StoryAppView } from '@/components/mcp-app/story-app-view';
import { SharedStoryUnavailable } from '@/components/shared-story-unavailable';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { InlinedMapBoundariesProvider } from '@/contexts/inlined-map-boundaries';
import { DateFormatProvider } from '@/hooks/use-date-format';
import { isNotFoundError } from '@/lib/trpc-error';
import { trpc } from '@/main';

type GuestStory = {
	storyId: string;
	title: string;
	format: string;
	code: string;
	queryData: QueryDataMap | null;
	mapBoundaries: Record<string, StoryMapBoundary>;
	theme: StoryThemePair | null;
	dateFormat: DateFormatSettings;
};

export function GuestCodeForm({
	codeSent,
	isSending,
	isVerifying,
	error,
	onSend,
	onVerify,
}: {
	codeSent: boolean;
	isSending: boolean;
	isVerifying: boolean;
	error?: string;
	onSend: () => void;
	onVerify: (code: string) => void;
}) {
	const [code, setCode] = useState('');
	const digits = code.replace(/\D/g, '').slice(0, 6);

	if (!codeSent) {
		return (
			<div className='mx-auto flex w-full max-w-sm flex-col gap-4 px-4 py-16'>
				<h1 className='text-lg font-medium'>Get a one-time code</h1>
				<p className='text-sm text-muted-foreground'>
					We'll email a 6-digit code to the invited address. It expires in 10 minutes.
				</p>
				{error && <p className='text-sm text-destructive'>{error}</p>}
				<Button type='button' disabled={isSending} onClick={onSend}>
					Email me a code
				</Button>
			</div>
		);
	}

	return (
		<div className='mx-auto flex w-full max-w-sm flex-col gap-4 px-4 py-16'>
			<h1 className='text-lg font-medium'>Enter your one-time code</h1>
			<p className='text-sm text-muted-foreground'>
				We sent a 6-digit code to the invited email. It expires in 10 minutes, and asking again within 30
				seconds keeps the same code.
			</p>
			<form
				className='flex flex-col gap-3'
				onSubmit={(event) => {
					event.preventDefault();
					if (digits.length === 6) {
						onVerify(digits);
					}
				}}
			>
				<Input
					inputMode='numeric'
					autoComplete='one-time-code'
					placeholder='123456'
					value={digits}
					onChange={(event) => setCode(event.target.value)}
					aria-label='One-time code'
				/>
				{error && <p className='text-sm text-destructive'>{error}</p>}
				<Button type='submit' disabled={digits.length !== 6 || isVerifying}>
					Continue
				</Button>
			</form>
			<Button type='button' variant='ghost' disabled={isSending} onClick={onSend}>
				Send a new code
			</Button>
		</div>
	);
}

export function GuestStoryPlaceholder({ isLoading, error }: { isLoading: boolean; error: unknown }) {
	if (isLoading) {
		return (
			<div className='flex min-h-[14rem] items-center justify-center py-10'>
				<Spinner />
			</div>
		);
	}
	return (
		<SharedStoryUnavailable
			message={
				error && !isNotFoundError(error)
					? "This story couldn't be loaded. Try again in a moment."
					: 'This link is no longer valid.'
			}
		/>
	);
}

export function GuestStoryView({ access, story }: { access: StoryLinkAccess; story: GuestStory }) {
	return (
		<DateFormatProvider value={story.dateFormat}>
			{story.format === 'custom' ? (
				<GuestCustomStoryView access={access} title={story.title} />
			) : (
				<InlinedMapBoundariesProvider value={story.mapBoundaries}>
					<StoryAppView
						storyId={story.storyId}
						linkAccess={access}
						title={story.title}
						code={story.code}
						queryData={story.queryData}
						theme={story.theme}
					/>
				</InlinedMapBoundariesProvider>
			)}
		</DateFormatProvider>
	);
}

function GuestCustomStoryView({ access, title }: { access: StoryLinkAccess; title: string }) {
	const contentQuery = useQuery(trpc.storyGuest.getCustomVersion.queryOptions(access));
	const content = contentQuery.data;
	const dataSource = useMemo<CustomStoryDataSource>(() => ({ kind: 'guest', access }), [access]);

	return (
		<div className='flex h-full min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden bg-background'>
			<McpAppHeader title={content?.title ?? title} />
			<div className='relative flex min-h-0 flex-1 flex-col'>
				<CustomStoryBody
					dataSource={dataSource}
					content={content}
					isLoading={contentQuery.isLoading}
					error={contentQuery.error}
					hasPublishedVersion
				/>
			</div>
		</div>
	);
}
