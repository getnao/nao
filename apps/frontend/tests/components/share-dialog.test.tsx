// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubScrollIntoView } from '../helpers/browser-stubs';
import type { ShareModel } from '@/hooks/use-share-target';
import type { ShareDraft } from '@/lib/share-draft';
import type * as ShareDialogHooks from '@/hooks/use-share-dialog';
import type { ShareOwner } from '@/lib/share-access';
import { ShareDialog } from '@/components/share-dialog';

const ADA_GRANT = {
	key: 'user:ada',
	kind: 'user' as const,
	id: 'ada',
	name: 'Ada',
	detail: '',
	role: 'viewer' as const,
};
const ADA = { id: 'ada', name: 'Ada', email: 'ada@example.com' };
const GRACE = { id: 'grace', name: 'Grace', email: 'grace@example.com' };

const mocks = vi.hoisted(() => ({
	model: undefined as ShareModel | undefined,
	save: vi.fn(),
	setPublicLink: vi.fn(),
	transfer: vi.fn(),
	review: vi.fn(),
	editDraft: undefined as ((draft: ShareDraft) => void) | undefined,
	changeOwner: undefined as ((owner: ShareOwner) => void) | undefined,
	canShareToProject: false,
}));

const FOLDER_TREE = [
	{
		id: 'private',
		name: 'My private folder',
		parentId: null,
		visibility: 'private',
		systemType: 'private_folder',
		teamGroupIds: [],
	},
	{ id: 'reports', name: 'Reports', parentId: null, visibility: 'public', systemType: null, teamGroupIds: [] },
];

vi.mock('@tanstack/react-query', () => ({
	useQuery: (options: { queryKey?: string[] }) => ({
		data: { transferRecipients: [], folderTree: FOLDER_TREE }[options.queryKey?.[0] ?? ''] ?? false,
	}),
	useQueryClient: () => ({ invalidateQueries: async () => undefined }),
	useMutation: (options?: {
		mutationKey?: string[];
		onSuccess?: (data: undefined, variables: { isApproved: boolean }) => unknown;
	}) => ({
		mutate:
			options?.mutationKey?.[0] === 'reviewRowSecurityBypass'
				? (variables: { isApproved: boolean }) => {
						mocks.review(variables);
						return options.onSuccess?.(undefined, variables);
					}
				: mocks.transfer,
		reset: vi.fn(),
		isPending: false,
		error: null,
	}),
}));
vi.mock('@/main', () => ({
	trpc: {
		authConfig: { smtp: { isSetup: { queryOptions: () => ({}) } } },
		storyFolder: { listTree: { queryOptions: () => ({ queryKey: ['folderTree'] }) } },
		story: {
			listTransferRecipients: { queryOptions: () => ({ queryKey: ['transferRecipients'] }) },
			transferOwnership: { mutationOptions: () => ({}) },
		},
		storyShare: {
			pathKey: () => [['storyShare']],
			reviewRowSecurityBypass: {
				mutationOptions: (options: object) => ({ ...options, mutationKey: ['reviewRowSecurityBypass'] }),
			},
		},
	},
}));
vi.mock('@/lib/auth-client', () => ({ useSession: () => ({ data: { user: { id: 'owner' } } }) }));
vi.mock('@/hooks/use-share-target', () => ({
	useShareTarget: () => ({
		isLoading: false,
		model: mocks.model,
		refetch: vi.fn(),
		commands: { save: mocks.save, setPublicLink: mocks.setPublicLink, invalidate: async () => undefined },
	}),
}));
vi.mock('@/hooks/use-share-dialog', async (importOriginal) => ({
	...(await importOriginal<typeof ShareDialogHooks>()),
	useShareAudience: () => ({ canShareToProject: mocks.canShareToProject, isLoading: false }),
	useShareCandidates: () => ({ candidates: [], isLoading: false }),
}));
vi.mock('@/components/share-access-panel', () => ({
	ShareAccessPanel: ({
		draft,
		onDraftChange,
		onChangeOwner,
		children,
	}: {
		draft: ShareDraft;
		onDraftChange: (draft: ShareDraft) => void;
		onChangeOwner?: (owner: ShareOwner) => void;
		children?: React.ReactNode;
	}) => {
		mocks.editDraft = onDraftChange;
		mocks.changeOwner = onChangeOwner;
		return (
			<>
				<output aria-label='draft'>{`${draft.visibility}:${draft.grants.length}`}</output>
				{children}
			</>
		);
	},
}));

describe('ShareDialog', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		stubScrollIntoView();
		mocks.canShareToProject = false;
		mocks.model = storyModel({ isShared: false });
		mocks.save.mockResolvedValue('https://nao.test/stories/story-1');
	});

	afterEach(cleanup);

	it.each([
		{
			case: 'an admin turns on a link that is off',
			isShared: true,
			publicLink: { url: null, canEnable: true, isBlockedByProject: false },
			switchDisabled: false,
			label: 'Public link: anyone can view, no sign-in',
			copyButtons: ['Copy link'],
		},
		{
			case: 'an owner who is not an admin cannot turn it on',
			isShared: true,
			publicLink: { url: null, canEnable: false, isBlockedByProject: false },
			switchDisabled: true,
			label: 'Public link: only an admin can turn it on',
			copyButtons: ['Copy link'],
		},
		{
			case: 'nobody can turn it on in a project that restricts rows or columns',
			isShared: true,
			publicLink: { url: null, canEnable: false, isBlockedByProject: true },
			switchDisabled: true,
			label: 'Public link: unavailable while this project restricts rows or columns',
			copyButtons: ['Copy link'],
		},
		{
			case: 'an owner who is not an admin can copy and turn off a link that is on',
			isShared: true,
			publicLink: {
				url: 'https://nao.test/shared-story/public/token',
				canEnable: false,
				isBlockedByProject: false,
			},
			switchDisabled: false,
			label: 'Public link: anyone can view, no sign-in',
			copyButtons: ['Copy link', 'Copy public link'],
		},
		{
			case: 'a link left on once the project restricts rows or columns can be turned off but not copied',
			isShared: true,
			publicLink: {
				url: 'https://nao.test/shared-story/public/token',
				canEnable: false,
				isBlockedByProject: true,
			},
			switchDisabled: false,
			label: 'Public link: paused while this project restricts rows or columns',
			copyButtons: ['Copy link'],
		},
		{
			case: 'a story shared with nobody only offers its public link',
			isShared: false,
			publicLink: {
				url: 'https://nao.test/shared-story/public/token',
				canEnable: true,
				isBlockedByProject: false,
			},
			switchDisabled: false,
			label: 'Public link: anyone can view, no sign-in',
			copyButtons: ['Copy public link'],
		},
	])('public link: $case', ({ isShared, publicLink, switchDisabled, label, copyButtons }) => {
		mocks.model = storyModel({ isShared, grants: isShared ? [ADA_GRANT] : [], publicLink });
		renderDialog();

		expect(screen.getByRole('switch', { name: 'Public link' })).toHaveProperty('disabled', switchDisabled);
		expect(screen.getByText(label)).toBeTruthy();
		expect(screen.queryAllByRole('button', { name: /^Copy/ }).map((button) => button.textContent)).toEqual(
			copyButtons,
		);
	});

	it('turns the public link off from its switch', async () => {
		mocks.setPublicLink.mockResolvedValue(undefined);
		mocks.model = storyModel({
			publicLink: {
				url: 'https://nao.test/shared-story/public/token',
				canEnable: true,
				isBlockedByProject: false,
			},
		});
		renderDialog();

		await act(async () => fireEvent.click(screen.getByRole('switch', { name: 'Public link' })));

		expect(mocks.setPublicLink).toHaveBeenCalledWith(false);
	});

	it('cannot share a story with nobody', () => {
		renderDialog();

		expect(screen.getByRole('button', { name: 'Share & copy link' })).toHaveProperty('disabled', true);
	});

	it('follows the project sharing right until the person changes the draft', () => {
		const { rerender } = renderDialog();
		expect(screen.getByLabelText('draft').textContent).toBe('specific:0');

		mocks.canShareToProject = true;
		rerender(<ShareDialog open onOpenChange={vi.fn()} target={STORY_TARGET} />);

		expect(screen.getByLabelText('draft').textContent).toBe('project:0');
	});

	it('stops sharing a shared story from its own button', async () => {
		mocks.model = storyModel({ isShared: true, grants: [ADA_GRANT] });
		renderDialog();

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
		});

		expect(mocks.save).toHaveBeenCalledWith(
			{ visibility: 'specific', projectRole: 'viewer', grants: [] },
			{ notify: false },
		);
	});

	it('retries with the draft on screen, not the one that failed', async () => {
		mocks.model = storyModel({ isShared: true, grants: [ADA_GRANT] });
		mocks.save.mockRejectedValueOnce(new Error('Network down'));
		renderDialog();
		act(() => {
			mocks.editDraft?.({ visibility: 'project', projectRole: 'viewer', grants: [] });
		});
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		});

		act(() => {
			mocks.editDraft?.({ visibility: 'project', projectRole: 'editor', grants: [] });
		});
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		});

		expect(mocks.save).toHaveBeenLastCalledWith(
			{ visibility: 'project', projectRole: 'editor', grants: [] },
			expect.anything(),
		);
	});

	it('files the story in the last used folder that fits once shared with the project', async () => {
		mocks.model = storyModel({
			isShared: true,
			grants: [ADA_GRANT],
			placement: { folderId: 'private', lastUsedFolderId: 'reports' },
		});
		renderDialog();
		act(() => mocks.editDraft?.({ visibility: 'project', projectRole: 'viewer', grants: [] }));
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		});

		expect(mocks.save).toHaveBeenCalledWith(expect.anything(), { notify: false, folderId: 'reports' });
	});

	it('leaves a story in a folder its owner cannot see until they pick another one', async () => {
		mocks.model = storyModel({
			isShared: true,
			grants: [ADA_GRANT],
			placement: { folderId: 'hidden-team-folder', lastUsedFolderId: null },
		});
		renderDialog();

		expect(screen.getByRole('button', { name: 'Save in' }).textContent).toBe('Current folder');
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

		act(() =>
			mocks.editDraft?.({
				visibility: 'specific',
				projectRole: 'viewer',
				grants: [{ ...ADA_GRANT, role: 'editor' }],
			}),
		);
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		});
		expect(mocks.save).toHaveBeenCalledWith(expect.anything(), { notify: false, folderId: undefined });
	});

	it('moves a project-wide story to the private folder with nobody picked yet', async () => {
		mocks.canShareToProject = true;
		mocks.model = storyModel({
			isShared: true,
			generalAccess: { visibility: 'project', projectRole: 'viewer' },
			placement: { folderId: 'reports', lastUsedFolderId: null },
		});
		renderDialog();
		fireEvent.click(screen.getByRole('button', { name: 'Save in' }));
		fireEvent.click(screen.getByRole('button', { name: /My private folder/ }));

		expect(screen.getByLabelText('draft').textContent).toBe('specific:0');
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
		});
		expect(mocks.save).toHaveBeenCalledWith(expect.anything(), { notify: false, folderId: 'private' });
	});

	it('transfers ownership to the member picked, once confirmed', () => {
		renderDialog();
		act(() => mocks.changeOwner?.(GRACE));

		expect(mocks.transfer).not.toHaveBeenCalled();
		const confirmation = screen.getByRole('dialog', { name: 'Transfer ownership to Grace?' });
		fireEvent.click(within(confirmation).getByRole('button', { name: 'Transfer' }));

		expect(mocks.transfer).toHaveBeenCalledWith({ storyId: 'story-1', recipientId: 'grace' });
	});

	it('asks to save edited sharing before transferring, so the new owner gets the sharing shown', () => {
		mocks.model = storyModel({ isShared: true, grants: [ADA_GRANT] });
		renderDialog();
		act(() => mocks.editDraft?.({ visibility: 'project', projectRole: 'viewer', grants: [] }));
		act(() => mocks.changeOwner?.(GRACE));

		const confirmation = screen.getByRole('dialog', { name: 'Transfer ownership to Grace?' });

		expect(within(confirmation).getByRole('button', { name: 'Transfer' }).hasAttribute('disabled')).toBe(true);
		expect(within(confirmation).getByText(/Save or cancel your sharing changes first/)).toBeTruthy();
	});

	it('cancels an ownership transfer without running it', () => {
		renderDialog();
		act(() => mocks.changeOwner?.(ADA));

		const confirmation = screen.getByRole('dialog', { name: 'Transfer ownership to Ada?' });
		fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' }));

		expect(screen.queryByRole('dialog', { name: 'Transfer ownership to Ada?' })).toBeNull();
		expect(mocks.transfer).not.toHaveBeenCalled();
	});

	it("warns that viewers will see the owner's rows and saves the request for an admin", async () => {
		mocks.model = storyModel({
			isShared: true,
			grants: [ADA_GRANT],
			rowSecurity: { bypass: null, canApprove: false },
		});
		renderDialog();

		fireEvent.click(screen.getByRole('checkbox', { name: 'Share with my row-level data rights' }));
		expect(
			screen.getByText(
				/Viewers will see your rows, in the tables and columns they can already access\. Editors keep their own rows, since they can change the story.s queries\. An admin must approve it first/,
			),
		).toBeTruthy();
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		});

		expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ bypassRowSecurity: true }), {
			notify: false,
			folderId: undefined,
		});
	});

	it('lets an admin approve a pending request, and only an admin', () => {
		const pending = { isShared: true, grants: [ADA_GRANT] };
		mocks.model = storyModel({ ...pending, rowSecurity: { bypass: 'pending', canApprove: false } });
		const { rerender } = renderDialog();
		expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();

		mocks.model = storyModel({ ...pending, rowSecurity: { bypass: 'pending', canApprove: true } });
		rerender(<ShareDialog open onOpenChange={vi.fn()} target={STORY_TARGET} />);
		fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

		expect(mocks.review).toHaveBeenCalledWith({ storyId: 'story-1', isApproved: true });
	});

	it('keeps a declined request declined when the admin then saves their other edits', async () => {
		mocks.model = storyModel({
			isShared: true,
			grants: [ADA_GRANT],
			rowSecurity: { bypass: 'pending', canApprove: true },
		});
		renderDialog();
		const graceGrant = { ...ADA_GRANT, key: 'user:grace', id: 'grace', name: 'Grace' };
		act(() =>
			mocks.editDraft?.({
				visibility: 'specific',
				projectRole: 'viewer',
				grants: [ADA_GRANT, graceGrant],
				bypassRowSecurity: true,
			}),
		);

		fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
		await act(async () => {
			fireEvent.click(
				within(screen.getByRole('dialog', { name: 'Decline this request?' })).getByRole('button', {
					name: 'Decline',
				}),
			);
		});
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		});

		expect(mocks.save).toHaveBeenCalledWith(
			expect.objectContaining({ grants: [ADA_GRANT, graceGrant], bypassRowSecurity: false }),
			expect.anything(),
		);
	});
});

const STORY_TARGET = { kind: 'story' as const, chatId: 'chat-1', storySlug: 'revenue' };

function renderDialog() {
	return render(<ShareDialog open onOpenChange={vi.fn()} target={STORY_TARGET} />);
}

function storyModel(model: Partial<ShareModel>): ShareModel {
	return {
		itemLabel: 'story',
		storyId: 'story-1',
		owner: { id: 'owner', name: 'Owner', email: 'owner@example.com' },
		grants: [],
		generalAccess: { visibility: 'specific', projectRole: 'viewer' },
		isShared: false,
		canManage: true,
		withRoles: true,
		withGroups: true,
		shareUrl: 'https://nao.test/stories/story-1',
		placement: null,
		rowSecurity: null,
		canInviteGuests: false,
		knownGuestEmails: [],
		publicLink: null,
		...model,
	};
}
