import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import { Button } from '@/components/ui/button';
import { SettingsCard } from '@/components/ui/settings-card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { trpc } from '@/main';

const TOP_BY_LABELS: Record<string, string> = {
	messages: 'messages',
	sqlQueries: 'SQL queries',
	hours: 'time',
	conversations: 'chats',
};

/** Every member's frozen Wrapped, with a way to watch it as they do. */
export function OrgWrappedMembers() {
	const queryClient = useQueryClient();
	const overview = useQuery(trpc.wrapped.getOverview.queryOptions());
	const onChange = () => queryClient.invalidateQueries({ queryKey: trpc.wrapped.pathKey() });
	const generate = useMutation(trpc.wrapped.generate.mutationOptions({ onSuccess: onChange }));
	const reset = useMutation(trpc.wrapped.reset.mutationOptions({ onSuccess: onChange }));
	const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const { frozenAt, windowEnd, members = [] } = overview.data ?? {};
	const error = overview.error ?? generate.error ?? reset.error;

	return (
		<SettingsCard
			title="Members' Wrapped"
			description={
				frozenAt && windowEnd
					? `Frozen on ${formatDate(frozenAt)} for ${members.length} ${members.length === 1 ? 'member' : 'members'}, counting January to ${lastCountedMonth(windowEnd)}. It never changes afterwards, and members who join later get none.`
					: 'Not generated yet. It is generated for every active member the first time someone opens Wrapped, or now.'
			}
			action={
				frozenAt ? (
					import.meta.env.DEV && (
						<Button variant='secondary' size='sm' onClick={() => reset.mutate()} disabled={reset.isPending}>
							{reset.isPending ? 'Resetting...' : 'Reset (dev)'}
						</Button>
					)
				) : (
					<Button
						variant='secondary'
						size='sm'
						onClick={() => generate.mutate({ timeZone })}
						disabled={generate.isPending || !overview.data}
					>
						{generate.isPending ? 'Generating...' : 'Generate now'}
					</Button>
				)
			}
			flush
		>
			{error ? (
				<div className='p-4 text-sm text-destructive'>{error.message}</div>
			) : members.length > 0 ? (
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
								<TableHead>Chart</TableHead>
								<TableHead />
							</TableRow>
						</TableHeader>
						<TableBody>
							{members.map((member) => (
								<TableRow key={member.userId}>
									<TableCell>
										<div className='font-medium'>{member.name}</div>
										<div className='text-xs text-muted-foreground'>{member.email}</div>
									</TableCell>
									<TableCell>{member.messages.toLocaleString('en-US')}</TableCell>
									<TableCell>{member.conversations.toLocaleString('en-US')}</TableCell>
									<TableCell>{member.sqlQueries.toLocaleString('en-US')}</TableCell>
									<TableCell>{member.hours.toLocaleString('en-US')}</TableCell>
									<TableCell>
										{member.topPct}% · {TOP_BY_LABELS[member.topBy] ?? member.topBy}
									</TableCell>
									<TableCell>
										<Link
											to='/wrapped'
											search={{ member: member.userId, slide: 'chart' }}
											className='hover:underline'
										>
											{member.profile}
										</Link>
										<div className='text-xs text-muted-foreground'>{member.chart}</div>
									</TableCell>
									<TableCell className='text-right'>
										<Button variant='ghost' size='sm' asChild>
											<Link to='/wrapped' search={{ member: member.userId }}>
												View
											</Link>
										</Button>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			) : null}
		</SettingsCard>
	);
}

function formatDate(date: Date): string {
	return date.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' });
}

function lastCountedMonth(windowEnd: Date): string {
	return new Date(windowEnd.getTime() - 1).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
}
