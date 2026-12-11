// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubScrollIntoView } from '../helpers/browser-stubs';
import type { ShareCandidate } from '@/lib/share-access';
import type { ShareDraft } from '@/lib/share-draft';
import { ShareAccessPanel } from '@/components/share-access-panel';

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
		expect(screen.queryByRole('searchbox')).toBeNull();
	});

	it('shows project members only after the list is opened', () => {
		stubScrollIntoView();
		renderPanel({ draft: projectDraft() });

		fireEvent.click(screen.getByRole('button', { name: 'Show people in the project' }));

		expect(screen.getByText('Ada')).toBeTruthy();
		expect(screen.getByRole('searchbox')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Hide people in the project' })).toBeTruthy();
	});

	it('still lists people immediately when sharing with specific people', () => {
		stubScrollIntoView();
		renderPanel({
			draft: { visibility: 'specific', projectRole: 'viewer', grants: [] },
		});

		expect(screen.getByText('Ada')).toBeTruthy();
		expect(screen.getByText('Default')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Show people in the project' })).toBeNull();
	});
});

function renderPanel(overrides: { draft: ShareDraft }) {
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
