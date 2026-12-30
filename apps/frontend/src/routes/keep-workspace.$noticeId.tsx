import { useMutation, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowRight, CalendarClock, Building2 } from 'lucide-react';

import { BrandLogo } from '@/components/brand-logo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { ErrorMessage } from '@/components/ui/error-message';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import { trpc } from '@/main';

const unavailableMessage = 'This cleanup notice is no longer available.';
const deadlineFormatter = new Intl.DateTimeFormat(undefined, {
	year: 'numeric',
	month: 'short',
	day: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
	timeZone: 'UTC',
	timeZoneName: 'short',
});

export const Route = createFileRoute('/keep-workspace/$noticeId')({
	component: KeepWorkspacePage,
});

function KeepWorkspacePage() {
	const { noticeId } = Route.useParams();

	return (
		<main className='bg-panel flex min-h-0 flex-1 overflow-y-auto'>
			<div className='mx-auto my-auto w-full max-w-[758px] space-y-6 px-6 py-8'>
				<BrandLogo />
				<WorkspaceCleanupConfirmation key={noticeId} noticeId={noticeId} />
				<Button asChild variant='secondary'>
					<Link to='/'>Back to home</Link>
				</Button>
			</div>
		</main>
	);
}

function WorkspaceCleanupConfirmation({ noticeId }: { noticeId: string }) {
	const notice = useQuery({
		...trpc.organization.getWorkspaceCleanupNotice.queryOptions({ noticeId }),
		staleTime: 0,
		gcTime: 0,
	});
	const cancel = useMutation(trpc.organization.cancelWorkspaceCleanup.mutationOptions());

	if (cancel.isSuccess || notice.data?.status === 'cancelled') {
		return (
			<Card role='status'>
				<CardHeader>
					<h1 className='font-borna text-2xl font-medium'>
						{cancel.isSuccess ? 'Got it!' : 'No action needed'}
					</h1>
					<CardDescription>
						{cancel.isSuccess
							? 'The scheduled cleanup has been cancelled.'
							: 'The scheduled cleanup was already cancelled. You don’t need to do anything.'}
					</CardDescription>
				</CardHeader>
			</Card>
		);
	}

	if (notice.isPending) {
		return <Spinner aria-label='Loading cleanup notice' />;
	}

	if (notice.isError) {
		const message =
			notice.error.data?.code === 'BAD_REQUEST'
				? unavailableMessage
				: 'Could not load the cleanup notice. Refresh the page to try again.';
		return <ErrorMessage message={message} />;
	}

	if (!notice.data || notice.data.status === 'expired' || cancel.error?.data?.code === 'NOT_FOUND') {
		return <ErrorMessage message={unavailableMessage} />;
	}

	const { organizationName, deadlineAt } = notice.data;
	return (
		<Card className='grid gap-0 overflow-hidden py-0 shadow-sm md:grid-cols-[1.25fr_1fr]'>
			<CardContent className='flex flex-col gap-5 p-6 sm:p-7'>
				<Badge variant='outline' className='max-w-full'>
					<Building2 aria-hidden />
					<span className='truncate'>{organizationName}</span>
				</Badge>
				<div className='space-y-2'>
					<h1 className='font-borna text-[28px] leading-tight font-medium'>Keep your workspace</h1>
					<p className='text-muted-foreground text-sm leading-relaxed'>
						No one in your organization has sent a message in nao in the past 30 days. Confirm to keep your
						workspace and its settings.
					</p>
				</div>
				<div className='mt-auto flex flex-col items-start gap-3'>
					<Button
						type='button'
						size='lg'
						isLoading={cancel.isPending}
						onClick={() => cancel.mutate({ noticeId })}
					>
						Keep my workspace <ArrowRight aria-hidden />
					</Button>
					{cancel.isError && (
						<div role='alert'>
							<ErrorMessage message='Could not cancel the cleanup. Try again.' />
						</div>
					)}
					<p className='text-muted-foreground text-xs'>Only one organization admin needs to confirm.</p>
				</div>
			</CardContent>
			<CardContent className='bg-panel flex flex-col gap-4 border-t p-6 md:border-t-0 md:border-l'>
				<div className='space-y-2'>
					<Badge
						variant='outline'
						className='border-transparent bg-amber-500/10 text-amber-700 dark:text-amber-400'
					>
						<CalendarClock aria-hidden /> Confirm by
					</Badge>
					{deadlineAt ? (
						<time className='block text-sm font-medium' dateTime={deadlineAt.toISOString()}>
							{deadlineFormatter.format(deadlineAt)}
						</time>
					) : (
						<p className='text-sm font-medium'>Five days after the warning email is sent</p>
					)}
				</div>
				<Separator />
				<div className='space-y-2.5 text-sm'>
					<h2 className='font-medium'>If no one confirms</h2>
					<ul className='text-muted-foreground list-disc space-y-2 pl-5'>
						<li>Your organization’s workspace will be deactivated</li>
						<li>Saved environment variables, sandbox secrets, and workspace credentials will be deleted</li>
						<li>API keys and project MCP sessions will be revoked</li>
					</ul>
					<p className='text-muted-foreground'>
						Workspace content and story sharing settings won’t be deleted.
					</p>
				</div>
			</CardContent>
		</Card>
	);
}
