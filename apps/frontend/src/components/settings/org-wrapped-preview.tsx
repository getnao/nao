import { useQuery } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { SettingsCard } from '@/components/ui/settings-card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { trpc } from '@/main';

export function OrgWrappedPreview() {
	const wrapped = useQuery({ ...trpc.organization.previewWrapped.queryOptions(), enabled: false });
	const members = useQuery(trpc.organization.getMembers.queryOptions());
	const memberNames = new Map(members.data?.map((member) => [member.id, member.name || member.email]));
	const rows = [...(wrapped.data ?? [])].sort((a, b) => b.stats.messages - a.stats.messages);

	return (
		<SettingsCard
			title='Wrapped preview (dev)'
			description='Headline numbers, top word and politeness meter of every member who wrote a prompt, from January 2026 to the end of last month. Frozen shows the months a member’s saved deck counts.'
			action={
				<Button variant='secondary' size='sm' onClick={() => wrapped.refetch()} disabled={wrapped.isFetching}>
					{wrapped.isFetching ? 'Computing...' : 'Compute'}
				</Button>
			}
			flush
		>
			{wrapped.error ? (
				<div className='p-4 text-sm text-destructive'>{wrapped.error.message}</div>
			) : wrapped.data && rows.length === 0 ? (
				<div className='p-4 text-sm text-muted-foreground'>No prompts in 2026.</div>
			) : rows.length > 0 ? (
				<div className='overflow-x-auto'>
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Member</TableHead>
								<TableHead>Messages</TableHead>
								<TableHead>Chats</TableHead>
								<TableHead>SQL queries</TableHead>
								<TableHead>Hours</TableHead>
								<TableHead>Top %</TableHead>
								<TableHead>Frozen</TableHead>
								<TableHead>Top word</TableHead>
								<TableHead>Score</TableHead>
								<TableHead>Nicer than</TableHead>
								<TableHead>Prompts</TableHead>
								<TableHead>Nice / neutral / mean</TableHead>
								<TableHead>Insults</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map(({ userId, topWord, politeness, stats, frozenWindowEnd }) => (
								<TableRow key={userId}>
									<TableCell>{memberNames.get(userId) ?? userId}</TableCell>
									<TableCell>{stats.messages}</TableCell>
									<TableCell>{stats.conversations}</TableCell>
									<TableCell>{stats.sqlQueries}</TableCell>
									<TableCell>{stats.hours}</TableCell>
									<TableCell>{bestRank(stats.topPct)}</TableCell>
									<TableCell>
										{frozenWindowEnd ? `Jan–${lastCountedMonth(frozenWindowEnd)}` : '—'}
									</TableCell>
									<TableCell>{topWord ? `${topWord.word} (${topWord.count})` : '—'}</TableCell>
									<TableCell>{politeness.score.toFixed(1)}</TableCell>
									<TableCell>
										{politeness.nicerThanPercent === null ? '—' : `${politeness.nicerThanPercent}%`}
									</TableCell>
									<TableCell>{politeness.prompts}</TableCell>
									<TableCell>
										{politeness.nicePrompts} / {politeness.neutralPrompts} /{' '}
										{politeness.meanPrompts}
									</TableCell>
									<TableCell>{politeness.insultPrompts}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			) : null}
		</SettingsCard>
	);
}

/** The deck shows the member's best rank: the lowest top % across the metrics, ties going to the first listed. */
function bestRank(topPct: Record<string, number>): string {
	const [metric, percent] = Object.entries(topPct).reduce((best, entry) => (entry[1] < best[1] ? entry : best));
	return `${Math.max(1, percent)}% · ${metric}`;
}

function lastCountedMonth(windowEnd: Date): string {
	return new Date(windowEnd.getTime() - 1).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
}
