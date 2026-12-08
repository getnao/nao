import { Link, useRouter } from '@tanstack/react-router';
import { Check, Copy, LoaderCircle, Send, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { ErrorComponentProps } from '@tanstack/react-router';

import SlackIcon from '@/components/icons/slack.svg';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { useLocale } from '@/contexts/locale.provider';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from '@/lib/utils';

const slackChannelUrl = 'https://naolabs.slack.com/channels/help-nao';

/** Route error component: retrying invalidates the router so failed loaders run again, not only the render. */
export function RouterErrorPage({ error, info }: ErrorComponentProps) {
	const router = useRouter();
	const retryRoute = useCallback(() => {
		void router.invalidate();
	}, [router]);

	return <RouteErrorPage error={error} componentStack={info?.componentStack} reset={retryRoute} />;
}

export function RouteErrorPage({
	error,
	componentStack,
	fullScreen = false,
	reset,
}: {
	error?: unknown;
	componentStack?: string | null;
	fullScreen?: boolean;
	reset?: () => void;
}) {
	useResetAfterHotUpdate(reset);
	const isHomePage = window.location.pathname === '/';
	const pageUrl = `${window.location.origin}${window.location.pathname}`;
	const errorReport = getErrorReport(error, componentStack);
	const errorDetails = getErrorDetails(errorReport, pageUrl);
	const { t } = useLocale();
	const { copy: copyForSlack } = useCopyToClipboard();
	const { isCopied, copy: copyErrorDetails } = useCopyToClipboard();
	const [sendStatus, setSendStatus] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
	const [copyStatus, setCopyStatus] = useState<'idle' | 'copying' | 'failed'>('idle');

	const handleSlack = async () => {
		if (!errorDetails) {
			window.open(slackChannelUrl, '_blank', 'noopener,noreferrer');
			return;
		}
		setCopyStatus('copying');
		const copyPromise = copyForSlack(errorDetails);
		const slackWindow = window.open('about:blank', '_blank');
		if (slackWindow) {
			slackWindow.opener = null;
		}
		try {
			await copyPromise;
			setCopyStatus('idle');
			if (slackWindow) {
				slackWindow.location.replace(slackChannelUrl);
			} else {
				window.location.assign(slackChannelUrl);
			}
		} catch {
			slackWindow?.close();
			setCopyStatus('failed');
		}
	};

	const handleSendError = async () => {
		if (!errorReport) {
			return;
		}
		setSendStatus('sending');
		try {
			const response = await fetch('/api/error-reports', {
				signal: AbortSignal.timeout(10_000),
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					...errorReport,
					pageUrl,
				}),
			});
			setSendStatus(response.ok ? 'sent' : 'failed');
		} catch {
			setSendStatus('failed');
		}
	};

	return (
		<div
			className={cn(
				'flex items-center justify-center bg-background p-6',
				fullScreen ? 'min-h-screen' : 'h-full min-h-0 min-w-0 flex-1',
			)}
		>
			<div className='flex max-w-sm flex-col items-center gap-6 text-center'>
				<TriangleAlert className='size-10 stroke-[1.25] text-primary' aria-hidden />
				<div className='space-y-2'>
					<h1 className='text-lg font-medium tracking-tight'>{t('Something went wrong')}</h1>
					<p className='text-sm text-muted-foreground'>
						{t("We couldn't load this page.")}{' '}
						{t(isHomePage ? 'Reload the app and try again.' : 'Return home and try again.')}
					</p>
				</div>
				<div className='flex flex-col items-center'>
					{isHomePage ? (
						<Button onClick={() => window.location.reload()}>{t('Reload app')}</Button>
					) : (
						<Button asChild className='rounded-full'>
							{fullScreen ? <a href='/'>{t('Return to home')}</a> : <Link to='/'>{t('Return to home')}</Link>}
						</Button>
					)}
					<div className='mt-6 w-full space-y-2 border-t pt-4'>
						<p className='text-xs text-muted-foreground'>{t('Still having trouble?')}</p>
						<div className='flex flex-col items-center justify-center gap-2'>
							{errorReport && (
								<SimpleTooltip content={t(getSendStatusLabel(sendStatus))}>
									<Button
										variant='ghost'
										size='sm'
										aria-label={t(getSendStatusLabel(sendStatus))}
										disabled={sendStatus === 'sending'}
										onClick={() => void handleSendError()}
									>
										{sendStatus === 'sending' ? (
											<LoaderCircle className='size-3.5 animate-spin' />
										) : sendStatus === 'sent' ? (
											<Check className='size-3.5 text-emerald-500' />
										) : sendStatus === 'failed' ? (
											<X className='size-3.5 text-destructive' />
										) : (
											<Send className='size-3.5' />
										)}
										<span>{t(getSendStatusButtonLabel(sendStatus))}</span>
									</Button>
								</SimpleTooltip>
							)}
							<SimpleTooltip content={t(getSlackStatusLabel(copyStatus))}>
								<Button
									variant='ghost'
									size='sm'
									aria-label={t(getSlackStatusLabel(copyStatus))}
									disabled={copyStatus === 'copying'}
									onClick={() => void handleSlack()}
								>
									{copyStatus === 'copying' ? (
										<LoaderCircle className='size-3.5 animate-spin' />
									) : copyStatus === 'failed' ? (
										<X className='size-3.5 text-destructive' />
									) : (
										<SlackIcon className='size-3.5 [&_path]:fill-current' />
									)}
									<span>{t(copyStatus === 'failed' ? 'Try again' : 'Get help on Slack')}</span>
								</Button>
							</SimpleTooltip>
							{errorDetails && (
								<SimpleTooltip content={t(isCopied ? 'Error message copied' : 'Copy error message')}>
									<Button
										variant='ghost'
										size='sm'
										aria-label={t(isCopied ? 'Error message copied' : 'Copy error message')}
										onClick={() => void copyErrorDetails(errorDetails)}
									>
										{isCopied ? (
											<Check className='size-3.5 text-emerald-500' />
										) : (
											<Copy className='size-3.5' />
										)}
										<span>{t(isCopied ? 'Copied' : 'Copy error message')}</span>
									</Button>
								</SimpleTooltip>
							)}
						</div>
						{copyStatus === 'failed' && errorDetails && (
							<div className='space-y-2 rounded-lg border p-3 text-left'>
								<p className='text-xs text-muted-foreground'>
									{t("Couldn't copy automatically. Copy these details manually, then open Slack.")}
								</p>
								<pre className='max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 text-xs'>
									{errorDetails}
								</pre>
								<Button asChild variant='outline' size='sm'>
									<a href={slackChannelUrl} target='_blank' rel='noopener noreferrer'>
										{t('Open Slack anyway')}
									</a>
								</Button>
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

/** In development, retries the failed render after Vite hot-reloads a module, instead of keeping the error page. */
function useResetAfterHotUpdate(reset?: () => void) {
	useEffect(() => {
		const hot = import.meta.hot;
		if (!hot?.off || !reset) {
			return;
		}
		const handleHotUpdate = () => {
			reset();
		};
		hot.on('vite:afterUpdate', handleHotUpdate);
		return () => hot.off?.('vite:afterUpdate', handleHotUpdate);
	}, [reset]);
}

function getErrorReport(
	error: unknown,
	componentStack?: string | null,
): { message: string; stack?: string } | undefined {
	if (!(error instanceof Error)) {
		return undefined;
	}

	const reactStack = componentStack?.trim();
	const stack = [error.stack, reactStack && `React component stack:\n${reactStack}`].filter(Boolean).join('\n\n');
	return { message: `${error.name}: ${error.message}`, stack: stack || undefined };
}

function getErrorDetails(
	errorReport: { message: string; stack?: string } | undefined,
	pageUrl: string,
): string | undefined {
	if (!errorReport) {
		return undefined;
	}

	const details = [
		'Nao error report',
		'',
		`Error: ${errorReport.message}`,
		`Page: ${pageUrl}`,
		`Occurred: ${new Date().toISOString()}`,
	];
	if (errorReport.stack) {
		details.push('', 'Technical details:', errorReport.stack);
	}
	return details.join('\n');
}

function getSendStatusLabel(status: 'idle' | 'sending' | 'sent' | 'failed'): string {
	return {
		idle: 'Send an error report on our server',
		sending: 'Sending error report',
		sent: 'Error report sent',
		failed: 'Could not send error report',
	}[status];
}

function getSendStatusButtonLabel(status: 'idle' | 'sending' | 'sent' | 'failed'): string {
	return {
		idle: 'Sent automated report',
		sending: 'Reporting',
		sent: 'Reported',
		failed: 'Try again',
	}[status];
}

function getSlackStatusLabel(status: 'idle' | 'copying' | 'failed'): string {
	return {
		idle: 'Copy error details and open Slack',
		copying: 'Copying error details',
		failed: 'Could not copy error details',
	}[status];
}
