import { useMutation, useQuery } from '@tanstack/react-query';
import { useMatches } from '@tanstack/react-router';
import { domToJpeg } from 'modern-screenshot';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useIsDarkMode } from '@/contexts/theme.provider';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';
import { trpc } from '@/main';

const FIX_AUTO_MENTION = /\bfix[\s-]?auto\b/i;
const CLOSE_DELAY_AFTER_CREATED_MS = 2000;

export function AppIssueReporter() {
	const config = useQuery(trpc.system.getPublicConfig.queryOptions());
	const [open, setOpen] = useState(false);
	const report = useReportAppIssue();
	const screenshot = usePageScreenshot();
	const enabled = config.data?.appIssueReporterEnabled === true;
	const openReporter = () => {
		setOpen(true);
		screenshot.capture();
	};

	const changeOpen = (nextOpen: boolean) => {
		if (!nextOpen && !report.isPending) {
			report.reset();
		}
		setOpen(nextOpen);
	};

	useKeyboardShortcuts({ 'report-issue': enabled ? openReporter : undefined });
	useCloseOnceCreated({ open, report, setOpen });

	if (!enabled) {
		return null;
	}
	return (
		<Dialog open={open} onOpenChange={changeOpen}>
			<DialogContent className='sm:max-w-lg'>
				{open && <AppIssueDialogBody report={report} screenshot={screenshot.dataUrl} />}
			</DialogContent>
		</Dialog>
	);
}

type ReportAppIssue = ReturnType<typeof useReportAppIssue>;

/** `undefined` while capturing, `null` when the page could not be captured. */
type Screenshot = string | null | undefined;

function useReportAppIssue() {
	return useMutation(trpc.system.reportAppIssue.mutationOptions());
}

function useCloseOnceCreated({
	open,
	report,
	setOpen,
}: {
	open: boolean;
	report: ReportAppIssue;
	setOpen: (open: boolean) => void;
}) {
	const { data: createdIssue, reset } = report;

	useEffect(() => {
		if (!createdIssue) {
			return;
		}
		if (!open) {
			reset();
			return;
		}
		const timeout = setTimeout(() => {
			setOpen(false);
		}, CLOSE_DELAY_AFTER_CREATED_MS);
		return () => clearTimeout(timeout);
	}, [open, createdIssue, reset, setOpen]);
}

/**
 * Captures the app root only, so the dialog, rendered in a portal outside it, never shows up in the picture.
 * Cloning the page blocks the main thread, so the capture waits for the dialog to be painted first.
 */
function usePageScreenshot() {
	const [dataUrl, setDataUrl] = useState<Screenshot>(null);
	const latestCapture = useRef(0);

	const capture = () => {
		const appRoot = document.getElementById('app');
		if (!appRoot) {
			return;
		}
		const captureId = ++latestCapture.current;
		const isLatest = () => captureId === latestCapture.current;
		const settle = (result: Screenshot) => {
			if (isLatest()) {
				setDataUrl(result);
			}
		};
		setDataUrl(undefined);
		afterNextPaint(() => {
			if (!isLatest()) {
				return;
			}
			domToJpeg(appRoot, { quality: 0.85, backgroundColor: getComputedStyle(document.body).backgroundColor })
				.then(settle)
				.catch(() => settle(null));
		});
	};

	return { dataUrl, capture };
}

/** A timeout queued from an animation frame runs once that frame is painted. */
function afterNextPaint(callback: () => void) {
	requestAnimationFrame(() => setTimeout(callback));
}

function AppIssueDialogBody({ report, screenshot }: { report: ReportAppIssue; screenshot: Screenshot }) {
	const githubStatus = useQuery(trpc.github.getStatus.queryOptions());

	if (githubStatus.isPending) {
		return (
			<DialogHeader>
				<DialogTitle>Report an issue</DialogTitle>
				<DialogDescription>Checking your GitHub account…</DialogDescription>
			</DialogHeader>
		);
	}
	if (githubStatus.data?.connected === false) {
		return <ConnectGithubPrompt />;
	}
	return <AppIssueForm report={report} screenshot={screenshot} />;
}

function ConnectGithubPrompt() {
	return (
		<>
			<DialogHeader>
				<DialogTitle>Connect GitHub to report issues</DialogTitle>
				<DialogDescription>Issues are filed as you, with your GitHub account.</DialogDescription>
			</DialogHeader>
			<DialogFooter>
				<Button asChild>
					<a href={`/api/github/connect?returnTo=${encodeURIComponent('/settings/account')}`}>
						Connect GitHub
					</a>
				</Button>
			</DialogFooter>
		</>
	);
}

function AppIssueForm({ report, screenshot }: { report: ReportAppIssue; screenshot: Screenshot }) {
	const [title, setTitle] = useState('');
	const [description, setDescription] = useState('');
	const [fixAutoTicked, setFixAutoTicked] = useState(false);
	const [needsPreview, setNeedsPreview] = useState(false);
	const [attachScreenshot, setAttachScreenshot] = useState(true);
	const context = usePageContext();

	const fixAuto = fixAutoTicked || FIX_AUTO_MENTION.test(`${title} ${description}`);
	const isCapturing = attachScreenshot && screenshot === undefined;
	const canSubmit = title.trim().length > 0 && !report.isPending && !isCapturing;

	const submit = () => {
		if (canSubmit) {
			const attachedScreenshot = attachScreenshot && screenshot ? toBase64(screenshot) : undefined;
			report.mutate({
				title,
				description,
				fixAuto,
				needsPreview: fixAuto && needsPreview,
				context,
				screenshot: attachedScreenshot,
			});
		}
	};

	if (report.data) {
		return (
			<DialogHeader>
				<DialogTitle>Issue #{report.data.number} created</DialogTitle>
				<DialogDescription>
					<a href={report.data.url} target='_blank' rel='noreferrer' className='underline'>
						{report.data.url}
					</a>
				</DialogDescription>
			</DialogHeader>
		);
	}

	return (
		<form
			className='flex flex-col gap-4'
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
			onKeyDown={(event) => {
				if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
					event.preventDefault();
					submit();
				}
			}}
		>
			<DialogHeader>
				<DialogTitle>Report an issue</DialogTitle>
				<DialogDescription>
					Opens a GitHub issue as you, labelled from-app, with the page route ({context.route}), version,
					viewport and theme. Never the URL. A ticked screenshot is public on GitHub.
				</DialogDescription>
			</DialogHeader>
			<Input autoFocus placeholder='Title' value={title} onChange={(event) => setTitle(event.target.value)} />
			<Textarea
				className='field-sizing-fixed min-h-36 max-h-[60vh] resize-y'
				placeholder='What happened, what you expected…'
				value={description}
				onChange={(event) => setDescription(event.target.value)}
			/>
			<ScreenshotField screenshot={screenshot} attach={attachScreenshot} onAttachChange={setAttachScreenshot} />
			<label className='flex items-center gap-2 text-sm'>
				<Checkbox checked={fixAuto} onCheckedChange={(checked) => setFixAutoTicked(checked === true)} />
				Fix auto: let an agent pick it up and open a fix
			</label>
			{fixAuto && (
				<label className='flex items-center gap-2 pl-6 text-sm'>
					<Checkbox checked={needsPreview} onCheckedChange={(checked) => setNeedsPreview(checked === true)} />
					Deploy a preview of the fix's PR
				</label>
			)}
			{report.error && <p className='text-sm text-destructive'>{report.error.message}</p>}
			<DialogFooter>
				<Button type='submit' disabled={!canSubmit}>
					{report.isPending ? 'Creating…' : 'Create issue'}
				</Button>
			</DialogFooter>
		</form>
	);
}

function ScreenshotField({
	screenshot,
	attach,
	onAttachChange,
}: {
	screenshot: Screenshot;
	attach: boolean;
	onAttachChange: (attach: boolean) => void;
}) {
	if (screenshot === null) {
		return null;
	}
	return (
		<div className='flex flex-col gap-2'>
			<label className='flex items-center gap-2 text-sm'>
				<Checkbox checked={attach} onCheckedChange={(checked) => onAttachChange(checked === true)} />
				Attach a screenshot of the page
			</label>
			{attach &&
				(screenshot ? (
					<img
						src={screenshot}
						alt='Page screenshot'
						className='max-h-40 w-fit rounded-md border object-contain'
					/>
				) : (
					<p className='text-sm text-muted-foreground'>Capturing the page…</p>
				))}
		</div>
	);
}

function toBase64(dataUrl: string): string {
	return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

function usePageContext() {
	const route = useMatches({ select: (matches) => matches.at(-1)?.routeId ?? '__root__' });
	const isDarkMode = useIsDarkMode();
	return {
		route,
		viewport: `${window.innerWidth}x${window.innerHeight}`,
		theme: isDarkMode ? ('dark' as const) : ('light' as const),
	};
}
