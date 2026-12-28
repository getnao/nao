import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Play } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog';
import { SettingsCard } from '@/components/ui/settings-card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { trpc } from '@/main';

const TOP_BY_LABELS: Record<string, string> = {
	messages: 'messages',
	sqlQueries: 'SQL queries',
	hours: 'time',
	conversations: 'chats',
};

/** Up to this place the deck shows "#1" rather than a top %, which reads oddly in a small team. */
const MAX_SHOWN_RANK = 3;

/** Every member's frozen Wrapped, with a way to watch it as they do. */
export function OrgWrappedMembers() {
	const queryClient = useQueryClient();
	const overview = useQuery(trpc.wrapped.getOverview.queryOptions());
	const onChange = () => queryClient.invalidateQueries({ queryKey: trpc.wrapped.pathKey() });
	const generate = useMutation(trpc.wrapped.generate.mutationOptions({ onSuccess: onChange }));
	const [isConfirmOpen, setIsConfirmOpen] = useState(false);
	const regenerate = useMutation(
		trpc.wrapped.regenerate.mutationOptions({
			onSuccess: () => {
				setIsConfirmOpen(false);
				return onChange();
			},
		}),
	);
	const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const { frozenAt, windowEnd, members = [] } = overview.data ?? {};
	const error = overview.error ?? generate.error;

	return (
		<SettingsCard
			title="Members' Analysed"
			description={
				frozenAt && windowEnd
					? `${members.length} ${members.length === 1 ? 'member' : 'members'} · January to ${lastCountedMonth(windowEnd)}. Finalized on ${formatDate(frozenAt)}. New members and later activity aren’t included.`
					: 'Generate recaps for all active members now, or wait until the first member opens Analysed.'
			}
			action={
				frozenAt ? (
					<Button variant='secondary' size='sm' onClick={() => setIsConfirmOpen(true)}>
						Reset and recompute
					</Button>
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
					<Table className='tabular-nums'>
						<TableHeader className='bg-muted/50'>
							<TableRow>
								<TableHead>Member</TableHead>
								<TableHead className='text-right'>Messages</TableHead>
								<TableHead className='text-right'>Chats</TableHead>
								<TableHead className='text-right'>SQL queries</TableHead>
								<TableHead className='text-right'>Hours</TableHead>
								<TableHead>Standing</TableHead>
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
									<TableCell className='text-right'>
										{member.messages.toLocaleString('en-US')}
									</TableCell>
									<TableCell className='text-right'>
										{member.conversations.toLocaleString('en-US')}
									</TableCell>
									<TableCell className='text-right'>
										{member.sqlQueries.toLocaleString('en-US')}
									</TableCell>
									<TableCell className='text-right'>{member.hours.toLocaleString('en-US')}</TableCell>
									<TableCell>
										<span className='font-medium'>{standingLabel(member)}</span>
										<div className='text-xs text-muted-foreground'>
											{TOP_BY_LABELS[member.topBy] ?? member.topBy}
										</div>
									</TableCell>
									<TableCell>
										<Link
											to='/analysed'
											search={{ member: member.userId, slide: 'chart' }}
											className='font-medium text-primary hover:underline'
										>
											{member.profile}
										</Link>
										<div className='text-xs text-muted-foreground'>{member.chart}</div>
									</TableCell>
									<TableCell className='text-right'>
										<Button variant='outline' size='pill' asChild>
											<Link
												to='/analysed'
												search={{ member: member.userId }}
												aria-label={`View ${member.name}’s Analysed`}
											>
												<Play className='size-3 fill-current' />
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
			<ConfirmationDialog
				open={isConfirmOpen}
				onOpenChange={setIsConfirmOpen}
				title='Reset and recompute Analysed?'
				description='Every member’s Analysed is computed again from today’s data, new members included. Their numbers, chart and awards can change, and closing cards are written again on their next open.'
				confirmLabel={regenerate.isPending ? 'Recomputing...' : 'Reset and recompute'}
				onConfirm={() => regenerate.mutate({ timeZone })}
				isPending={regenerate.isPending}
				error={regenerate.error?.message}
				preventCloseWhilePending
			/>
		</SettingsCard>
	);
}

function standingLabel({ topRank, topPct }: { topRank?: number; topPct: number }): string {
	return topRank && topRank <= MAX_SHOWN_RANK ? `#${topRank}` : `Top ${topPct}%`;
}

function formatDate(date: Date): string {
	return date.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' });
}

function lastCountedMonth(windowEnd: Date): string {
	return new Date(windowEnd.getTime() - 1).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
}
