import { useQuery } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { SettingsCard } from '@/components/ui/settings-card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { trpc } from '@/main';

export function OrgWrappedPreview() {
	const wrapped = useQuery({ ...trpc.organization.previewWrapped.queryOptions(), enabled: false });
	const members = useQuery(trpc.organization.getMembers.queryOptions());
	const memberNames = new Map(members.data?.map((member) => [member.id, member.name || member.email]));
	const rows = [...(wrapped.data ?? [])].sort((a, b) => b.politeness.score - a.politeness.score);

	return (
		<SettingsCard
			title='Wrapped preview (dev)'
			description='Top word and politeness meter of every member, computed from their 2026 prompts.'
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
								<TableHead>Top word</TableHead>
								<TableHead>Score</TableHead>
								<TableHead>Nicer than</TableHead>
								<TableHead>Prompts</TableHead>
								<TableHead>Nice / neutral / mean</TableHead>
								<TableHead>Insults</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map(({ userId, topWord, politeness }) => (
								<TableRow key={userId}>
									<TableCell>{memberNames.get(userId) ?? userId}</TableCell>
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
