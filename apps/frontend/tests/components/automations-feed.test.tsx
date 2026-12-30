// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubScrollIntoView } from '../helpers/browser-stubs';
import { automationRunItem, notificationFeedItem, rowSecurityRequestItem } from '../helpers/notification-feed-item';
import type { ReactNode } from 'react';
import { AutomationsFeed } from '@/components/automations-feed';
import { TooltipProvider } from '@/components/ui/tooltip';
import { foldFeedItems } from '@/lib/inbox-folds';

vi.mock('@/components/tool-calls/display-chart', () => ({
	ChartDisplay: () => null,
}));
vi.mock('@/components/story-embeds', () => ({
	StoryChartEmbed: () => null,
	StoryMapEmbed: () => null,
	StoryTableEmbed: () => null,
}));
vi.mock('@/components/story-rendering', () => ({
	SegmentList: () => null,
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
	...(await importOriginal<object>()),
	Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock('@tanstack/react-query', async (importOriginal) => {
	const actual = await importOriginal<object>();
	return {
		...actual,
		useQuery: () => ({ data: undefined, isLoading: false }),
	};
});
vi.mock('@/main', () => ({
	trpc: {
		storyShare: { get: { queryOptions: () => ({ queryKey: ['storyShare.get'] }) } },
	},
}));

describe('AutomationsFeed', () => {
	beforeEach(() => stubScrollIntoView());
	afterEach(cleanup);

	it('does not tell users without creation access to create an Automation', () => {
		render(<AutomationsFeed items={[]} isLoading={false} hasAutomations={false} canCreateAutomation={false} />);

		expect(screen.getByText('Automation and live Story activity will appear here.')).toBeDefined();
		expect(screen.queryByText(/create your first automation/i)).toBeNull();
	});

	it('keeps the creation guidance for users with creation access', () => {
		render(<AutomationsFeed items={[]} isLoading={false} hasAutomations={false} canCreateAutomation />);

		expect(screen.getByText(/create your first automation/i)).toBeDefined();
	});

	it('tells someone they were given edit rights on a story already shared with them', () => {
		renderSharedNotification({ role: 'editor', isRoleChange: true });

		expect(screen.getByText(/gave you/).textContent).toBe('Alice gave you edit rights on this story.');
	});

	it('tells someone their access to a story was changed to view only', () => {
		renderSharedNotification({ role: 'viewer', isRoleChange: true });

		expect(screen.getByText(/changed your access/).textContent).toBe(
			'Alice changed your access to this story to view only.',
		);
	});

	it('tells a new recipient they can edit the story', () => {
		renderSharedNotification({ role: 'editor' });

		expect(screen.getByText(/shared this story/).textContent).toBe(
			'Alice shared this story with you, with edit rights.',
		);
	});

	it.each([
		{ readAt: null, read: true },
		{ readAt: new Date('2026-11-05T11:00:00Z'), read: false },
	])('toggles the read state of the active item to $read with the u shortcut', ({ readAt, read }) => {
		const onSetRead = vi.fn();
		renderSharedNotification({ role: 'viewer' }, { readAt, onSetRead });

		fireEvent.keyDown(window, { key: 'j' });
		fireEvent.keyDown(window, { key: 'u' });

		expect(onSetRead).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'notification-1' }), read);
	});

	it('shows Decline, Approve and Open story on a waiting request, and the approve icon on the row only opens it', () => {
		const onReviewRequest = vi.fn();
		const onOpenNotification = vi.fn();
		renderWaitingRequest(onReviewRequest, onOpenNotification);

		fireEvent.click(screen.getByRole('button', { name: 'Open to approve' }));

		expect(onReviewRequest).not.toHaveBeenCalled();
		expect(screen.getByText('2 people')).toBeDefined();

		fireEvent.click(screen.getByRole('button', { name: 'Open story' }));

		expect(onOpenNotification).toHaveBeenCalledExactlyOnceWith('notification-1', '/stories/story-1');

		fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

		expect(onReviewRequest).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id: 'notification-1' }),
			true,
		);
	});

	it('declines a waiting request with the note typed last, after a cancelled attempt', () => {
		const onReviewRequest = vi.fn();
		renderWaitingRequest(onReviewRequest);

		fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
		fireEvent.change(screen.getByPlaceholderText('Note to the requester'), { target: { value: 'Draft' } });
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		fireEvent.click(screen.getByRole('button', { name: 'Decline' }));

		const note = screen.getByPlaceholderText<HTMLTextAreaElement>('Note to the requester');
		expect(note.value).toBe('');

		fireEvent.change(note, { target: { value: 'Too broad' } });
		fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Decline' }));

		expect(onReviewRequest).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id: 'notification-1' }),
			false,
			'Too broad',
		);
	});

	it.each([
		{ ownerName: 'Marc', rows: 'your' },
		{ ownerName: 'Ada', rows: "Ada's" },
	])('tells a waiting requester whose rows, $ownerName, the request would share', ({ ownerName, rows }) => {
		render(
			<TooltipProvider>
				<AutomationsFeed
					items={[rowSecurityRequestItem('notification-1', { role: 'requester', ownerName })]}
					isLoading={false}
					hasAutomations={false}
					canCreateAutomation={false}
				/>
			</TooltipProvider>,
		);

		const sentences = screen.getAllByText(/Waiting for an admin/).map((sentence) => sentence.textContent);
		expect(new Set(sentences)).toEqual(
			new Set([`Waiting for an admin to approve sharing with ${rows} row-level data rights.`]),
		);
	});

	it('describes a decided request in the reading pane as asked, not as a new request', () => {
		render(
			<TooltipProvider>
				<AutomationsFeed
					layout='split'
					items={[
						rowSecurityRequestItem('notification-1', {
							role: 'requester',
							status: 'approved',
							decidedByName: 'Lea',
						}),
					]}
					isLoading={false}
					hasAutomations={false}
					canCreateAutomation={false}
				/>
			</TooltipProvider>,
		);

		expect(screen.getByText(/to share this story/).textContent).toBe(
			'Marc asked to share this story with their data rights.',
		);
	});

	it('lists under Earlier the failures a story problem kept before it works again', () => {
		render(
			<TooltipProvider>
				<AutomationsFeed
					layout='split'
					items={[
						notificationFeedItem('problem-1', {
							category: 'story_refresh',
							title: 'Scheduled refresh failed: Revenue',
							body: 'column renamed',
							payload: {
								kind: 'story_refresh',
								storyId: 'story-1',
								status: 'failed',
								failures: 3,
								resolvedAt: '2026-11-05T12:00:00Z',
								earlierFailures: [
									{
										failedAt: '2026-11-05T09:00:00Z',
										title: 'Refresh failed: Revenue',
										body: 'table missing',
									},
									{
										failedAt: '2026-11-05T08:00:00Z',
										title: 'Scheduled refresh failed: Revenue',
										body: 'timeout',
									},
								],
							},
						}),
					]}
					isLoading={false}
					hasAutomations={false}
					canCreateAutomation={false}
				/>
			</TooltipProvider>,
		);

		const earlier = within(screen.getByRole('heading', { name: 'Earlier' }).closest('section')!);
		expect(earlier.getAllByRole('listitem').map((row) => row.querySelector('div')?.textContent)).toEqual([
			'Refresh failed: Revenue · table missing',
			'timeout',
		]);
	});

	it('shows earlier feedback on a chat in full, with one Open chat for the whole row', () => {
		const [row] = foldFeedItems([
			chatFeedbackItem('latest-feedback', 'great'),
			chatFeedbackItem('earlier-feedback', 'not great at first without precision instructions'),
		]);
		render(
			<TooltipProvider>
				<AutomationsFeed
					layout='split'
					items={[row]}
					isLoading={false}
					hasAutomations={false}
					canCreateAutomation={false}
				/>
			</TooltipProvider>,
		);
		const earlier = within(screen.getByRole('heading', { name: 'Earlier' }).closest('section')!);

		expect(screen.getAllByRole('button', { name: 'Open chat' })).toHaveLength(1);
		expect(earlier.queryByRole('button')).toBeNull();
		expect(earlier.getByRole('listitem').textContent).toContain(
			'Ada left negative feedback: “not great at first without precision instructions”',
		);
	});

	it('opens the report of an earlier run folded into the row', () => {
		const [row] = foldFeedItems([
			automationRunItem('latest-run'),
			{
				...automationRunItem('earlier-run', {}, '2026-11-05T09:00:00Z'),
				output: { text: 'Revenue fell 12%', charts: [] },
			},
		]);
		render(
			<TooltipProvider>
				<AutomationsFeed
					layout='rows'
					items={[row]}
					isLoading={false}
					hasAutomations
					canCreateAutomation={false}
				/>
			</TooltipProvider>,
		);
		fireEvent.click(screen.getByText('automation-1'));
		const earlier = within(screen.getByRole('heading', { name: 'Earlier' }).closest('section')!);

		expect(screen.queryAllByText('Revenue fell 12%')).toHaveLength(1);

		fireEvent.click(earlier.getByRole('button', { expanded: false }));

		expect(screen.queryAllByText('Revenue fell 12%')).toHaveLength(2);
	});

	it('comes back to the item it was on and reports the next one picked', () => {
		const scrollIntoView = stubScrollIntoView();
		const onSelectedIdChange = vi.fn();
		const { container } = render(
			<TooltipProvider>
				<AutomationsFeed
					layout='split'
					items={[notificationFeedItem('first'), notificationFeedItem('second')]}
					initialSelectedId='second'
					onSelectedIdChange={onSelectedIdChange}
					isLoading={false}
					hasAutomations={false}
					canCreateAutomation={false}
				/>
			</TooltipProvider>,
		);
		const selectedRows = () =>
			[...container.querySelectorAll('[data-feed-item]')]
				.filter((row) => row.querySelector('[aria-current="true"]'))
				.map((row) => row.getAttribute('data-feed-item'));

		expect(selectedRows()).toEqual(['second']);
		expect(scrollIntoView).toHaveBeenCalledOnce();

		fireEvent.click(within(container.querySelector('[data-feed-item="first"]')!).getAllByRole('button')[0]);

		expect(selectedRows()).toEqual(['first']);
		expect(onSelectedIdChange).toHaveBeenCalledExactlyOnceWith('first');
	});

	it('opens the first item when the id from the URL is not in the list, even a malformed one', () => {
		const scrollIntoView = stubScrollIntoView();
		render(
			<TooltipProvider>
				<AutomationsFeed
					layout='split'
					items={[notificationFeedItem('first')]}
					initialSelectedId={'gone"]'}
					isLoading={false}
					hasAutomations={false}
					canCreateAutomation={false}
				/>
			</TooltipProvider>,
		);

		expect(
			screen.getByRole('button', { current: true }).closest('[data-feed-item]')?.getAttribute('data-feed-item'),
		).toBe('first');
		expect(scrollIntoView).not.toHaveBeenCalled();
	});
});

function renderWaitingRequest(onReviewRequest: () => void, onOpenNotification?: () => void) {
	render(
		<TooltipProvider>
			<AutomationsFeed
				layout='rows'
				items={[
					rowSecurityRequestItem(
						'notification-1',
						{ audienceLabel: '2 people' },
						{ title: 'Pricing', linkUrl: '/stories/story-1' },
					),
				]}
				onReviewRequest={onReviewRequest}
				onOpenNotification={onOpenNotification}
				isLoading={false}
				hasAutomations={false}
				canCreateAutomation={false}
			/>
		</TooltipProvider>,
	);
}

function chatFeedbackItem(id: string, explanation: string) {
	return notificationFeedItem(id, {
		category: 'feedback',
		title: 'Feedback received',
		linkUrl: '/settings/usage/replay/chat-1',
		payload: {
			kind: 'feedback',
			vote: explanation === 'great' ? 'up' : 'down',
			submitterName: 'Ada',
			chatTitle: 'Company Metrics',
			explanation,
		},
	});
}

function renderSharedNotification(
	access: { role: 'viewer' | 'editor'; isRoleChange?: boolean },
	options: { readAt?: Date | null; onSetRead?: (item: unknown, read: boolean) => void } = {},
) {
	render(
		<TooltipProvider>
			<AutomationsFeed
				layout='rows'
				items={[
					{
						kind: 'notification',
						id: 'notification-1',
						startedAt: new Date('2026-11-05T10:00:00Z'),
						notification: {
							id: 'notification-1',
							category: 'shared',
							title: 'Alice shared a story with you',
							body: '"Revenue"',
							linkUrl: null,
							payload: {
								kind: 'shared',
								sharerName: 'Alice',
								itemLabel: 'story',
								itemTitle: 'Revenue',
								visibility: 'specific',
								...access,
							},
							readAt: options.readAt ?? null,
						},
					},
				]}
				onSetRead={options.onSetRead}
				isLoading={false}
				hasAutomations={false}
				canCreateAutomation={false}
			/>
		</TooltipProvider>,
	);
}
