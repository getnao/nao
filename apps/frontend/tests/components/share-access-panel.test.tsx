// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubScrollIntoView } from '../helpers/browser-stubs';
import type { ShareCandidate } from '@/lib/share-access';
import type { ShareDraft } from '@/lib/share-draft';
import { ShareAccessPanel } from '@/components/share-access-panel';
import { guestShareCandidate } from '@/lib/share-access';

const OWNER = { id: 'owner', name: 'Owner', email: 'owner@example.com' };
const ADA: ShareCandidate = {
	key: 'user:ada',
	kind: 'user',
	id: 'ada',
	name: 'Ada',
	detail: 'ada@example.com',
};

afterEach(cleanup);

describe('ShareAccessPanel', () => {
	it('labels the project role as the default and keeps the member list folded', () => {
		stubScrollIntoView();
		renderPanel({ draft: projectDraft() });

		expect(screen.getByText('Default')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Role for everyone in the project' })).toBeTruthy();
		expect(screen.queryByText('Ada')).toBeNull();
		expect(screen.getByRole('searchbox')).toBeTruthy();
	});

	it('shows project members only after the list is opened', () => {
		stubScrollIntoView();
		renderPanel({ draft: projectDraft() });

		fireEvent.click(screen.getByRole('button', { name: 'Show Everyone in the project' }));

		expect(screen.getByText('Ada')).toBeTruthy();
		expect(screen.getByRole('searchbox')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Hide Everyone in the project' })).toBeTruthy();
	});

	it('keeps an External invite fold under the project list', () => {
		stubScrollIntoView();
		renderPanel({ draft: projectDraft(), canInviteGuests: true });

		expect(screen.getByText('External invite')).toBeTruthy();
		expect(screen.queryByText('Type an email above to invite someone outside the project')).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Show Everyone in the project' }));
		expect(screen.getByRole('button', { name: 'Hide Everyone in the project' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show External invite' }));
		expect(screen.getByText('Type an email above to invite someone outside the project')).toBeTruthy();
	});

	it('offers no External invite when the user cannot invite guests', () => {
		stubScrollIntoView();
		renderPanel({ draft: projectDraft(), canInviteGuests: false });

		expect(screen.queryByText('External invite')).toBeNull();
		expect(screen.getByPlaceholderText('Search people')).toBeTruthy();
	});

	it('opens External invite when an email is typed while the project list is folded', () => {
		stubScrollIntoView();
		renderPanel({ draft: projectDraft(), canInviteGuests: true });

		fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'client@example.com' } });

		expect(screen.getByText('client@example.com')).toBeTruthy();
		expect(screen.queryByText('Ada')).toBeNull();
	});

	it('hides unmatched people when an invite email is typed', () => {
		stubScrollIntoView();
		renderPanel({
			draft: { visibility: 'specific', projectRole: 'viewer', grants: [] },
			canInviteGuests: true,
		});

		fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'client@example.com' } });

		expect(screen.queryByText('Ada')).toBeNull();
		expect(screen.getByText('client@example.com')).toBeTruthy();
	});

	it('leaves everyone unselected when switching to specific people', () => {
		stubScrollIntoView();
		const guest = {
			key: 'guest:client@example.com',
			kind: 'guest' as const,
			id: 'client@example.com',
			name: 'client@example.com',
			detail: 'External',
			role: 'viewer' as const,
		};

		function Harness() {
			const [draft, setDraft] = useState<ShareDraft>({
				visibility: 'project',
				projectRole: 'viewer',
				grants: [guest],
			});
			return (
				<ShareAccessPanel
					owner={OWNER}
					currentUserId='owner'
					draft={draft}
					onDraftChange={setDraft}
					candidates={[ADA]}
					isLoadingCandidates={false}
					withRoles
					canManage
					canShareToProject
					canNotify={false}
					notify={false}
					onNotifyChange={vi.fn()}
					canInviteGuests
				/>
			);
		}

		render(<Harness />);
		fireEvent.click(screen.getByRole('button', { name: /Specific people/ }));

		expect(screen.getByRole('checkbox', { name: 'Ada' }).getAttribute('data-state')).toBe('unchecked');
		expect(screen.getByRole('checkbox', { name: 'Invite client@example.com' }).getAttribute('data-state')).toBe(
			'unchecked',
		);
	});

	it('selects a guest again when switching back to specific people if they were already on that share', () => {
		stubScrollIntoView();
		const guest = {
			key: 'guest:client@example.com',
			kind: 'guest' as const,
			id: 'client@example.com',
			name: 'client@example.com',
			detail: 'External',
			role: 'viewer' as const,
		};

		function Harness() {
			const [draft, setDraft] = useState<ShareDraft>({
				visibility: 'specific',
				projectRole: 'viewer',
				grants: [guest],
			});
			return (
				<ShareAccessPanel
					owner={OWNER}
					currentUserId='owner'
					draft={draft}
					onDraftChange={setDraft}
					candidates={[ADA]}
					isLoadingCandidates={false}
					withRoles
					canManage
					canShareToProject
					canNotify={false}
					notify={false}
					onNotifyChange={vi.fn()}
					canInviteGuests
				/>
			);
		}

		render(<Harness />);
		fireEvent.click(screen.getByRole('button', { name: /Entire project/ }));
		fireEvent.click(screen.getByRole('button', { name: /Specific people/ }));

		expect(screen.getByRole('checkbox', { name: 'Ada' }).getAttribute('data-state')).toBe('unchecked');
		expect(screen.getByRole('checkbox', { name: 'Invite client@example.com' }).getAttribute('data-state')).toBe(
			'checked',
		);
	});

	it('lists a known guest so they can be invited again', () => {
		stubScrollIntoView();
		render(
			<ShareAccessPanel
				owner={OWNER}
				currentUserId='owner'
				draft={{ visibility: 'project', projectRole: 'viewer', grants: [] }}
				onDraftChange={vi.fn()}
				candidates={[ADA, guestShareCandidate('client@example.com')]}
				isLoadingCandidates={false}
				withRoles
				canManage
				canShareToProject
				canNotify={false}
				notify={false}
				onNotifyChange={vi.fn()}
				canInviteGuests
			/>,
		);

		expect(screen.getByRole('checkbox', { name: 'Invite client@example.com' }).getAttribute('data-state')).toBe(
			'unchecked',
		);
	});

	it('keeps an invited guest listed after they are unchecked', () => {
		stubScrollIntoView();
		const guest = {
			key: 'guest:client@example.com',
			kind: 'guest' as const,
			id: 'client@example.com',
			name: 'client@example.com',
			detail: 'External',
			role: 'viewer' as const,
		};

		function Harness() {
			const [draft, setDraft] = useState<ShareDraft>({
				visibility: 'project',
				projectRole: 'viewer',
				grants: [guest],
			});
			return (
				<ShareAccessPanel
					owner={OWNER}
					currentUserId='owner'
					draft={draft}
					onDraftChange={setDraft}
					candidates={[ADA]}
					isLoadingCandidates={false}
					withRoles
					canManage
					canShareToProject
					canNotify={false}
					notify={false}
					onNotifyChange={vi.fn()}
					canInviteGuests
				/>
			);
		}

		render(<Harness />);
		fireEvent.click(screen.getByRole('checkbox', { name: 'Invite client@example.com' }));

		expect(screen.getByRole('checkbox', { name: 'Invite client@example.com' }).getAttribute('data-state')).toBe(
			'unchecked',
		);
		expect(screen.getByText('client@example.com')).toBeTruthy();
	});

	it('still lists people immediately when sharing with specific people', () => {
		stubScrollIntoView();
		renderPanel({
			draft: { visibility: 'specific', projectRole: 'viewer', grants: [] },
		});

		expect(screen.getByText('Ada')).toBeTruthy();
		expect(screen.getByText('Default')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Show Everyone in the project' })).toBeNull();
	});
});

function renderPanel(overrides: { draft: ShareDraft; canInviteGuests?: boolean }) {
	return render(
		<ShareAccessPanel
			owner={OWNER}
			currentUserId='owner'
			onDraftChange={vi.fn()}
			candidates={[ADA]}
			isLoadingCandidates={false}
			withRoles
			canManage
			canShareToProject
			canNotify={false}
			notify={false}
			onNotifyChange={vi.fn()}
			{...overrides}
		/>,
	);
}

function projectDraft(): ShareDraft {
	return { visibility: 'project', projectRole: 'viewer', grants: [] };
}
