import { useMutation, useQuery } from '@tanstack/react-query';
import { useMatches } from '@tanstack/react-router';
import { useState } from 'react';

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

export function AppIssueReporter() {
	const config = useQuery(trpc.system.getPublicConfig.queryOptions());
	const [open, setOpen] = useState(false);
	const report = useReportAppIssue();
	const enabled = config.data?.appIssueReporterEnabled === true;

	const changeOpen = (nextOpen: boolean) => {
		if (!nextOpen && !report.isPending) {
			report.reset();
		}
		setOpen(nextOpen);
	};

	useKeyboardShortcuts({ 'report-issue': enabled ? () => setOpen(true) : undefined });

	if (!enabled) {
		return null;
	}
	return (
		<Dialog open={open} onOpenChange={changeOpen}>
			<DialogContent className='sm:max-w-lg'>{open && <AppIssueDialogBody report={report} />}</DialogContent>
		</Dialog>
	);
}

type ReportAppIssue = ReturnType<typeof useReportAppIssue>;

function useReportAppIssue() {
	return useMutation(trpc.system.reportAppIssue.mutationOptions());
}

function AppIssueDialogBody({ report }: { report: ReportAppIssue }) {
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
	return <AppIssueForm report={report} />;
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

function AppIssueForm({ report }: { report: ReportAppIssue }) {
	const [title, setTitle] = useState('');
	const [description, setDescription] = useState('');
	const [fixAutoTicked, setFixAutoTicked] = useState(false);
	const context = usePageContext();

	const fixAuto = fixAutoTicked || FIX_AUTO_MENTION.test(`${title} ${description}`);
	const canSubmit = title.trim().length > 0 && !report.isPending;

	const submit = () => {
		if (canSubmit) {
			report.mutate({ title, description, fixAuto, context });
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
					Opens a GitHub issue as you, labelled from-app. Only the page route ({context.route}), version,
					viewport and theme are attached, never the URL or what is on screen.
				</DialogDescription>
			</DialogHeader>
			<Input autoFocus placeholder='Title' value={title} onChange={(event) => setTitle(event.target.value)} />
			<Textarea
				rows={6}
				placeholder='What happened, what you expected…'
				value={description}
				onChange={(event) => setDescription(event.target.value)}
			/>
			<label className='flex items-center gap-2 text-sm'>
				<Checkbox checked={fixAuto} onCheckedChange={(checked) => setFixAutoTicked(checked === true)} />
				Fix auto: let an agent pick it up and open a fix
			</label>
			{report.error && <p className='text-sm text-destructive'>{report.error.message}</p>}
			<DialogFooter>
				<Button type='submit' disabled={!canSubmit}>
					{report.isPending ? 'Creating…' : 'Create issue'}
				</Button>
			</DialogFooter>
		</form>
	);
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
