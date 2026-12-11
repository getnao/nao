import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	addOrgMemberIfMissing: vi.fn(),
	addProjectMember: vi.fn(),
	addProjectMemberWithUserGroups: vi.fn(),
	getOrganizationById: vi.fn(),
	getOrgMember: vi.fn(),
	getProjectById: vi.fn(),
	getUser: vi.fn(),
	reconcileGroupsMembershipsForUser: vi.fn(),
	recordOrganizationJoinCandidate: vi.fn(),
	recordProjectJoinCandidate: vi.fn(),
	updateOrgMemberRole: vi.fn(),
}));

vi.mock('../../src/queries/organization.queries', () => ({
	addOrgMemberIfMissing: mocks.addOrgMemberIfMissing,
	getOrganizationById: mocks.getOrganizationById,
	getOrgMember: mocks.getOrgMember,
	updateOrgMemberRole: mocks.updateOrgMemberRole,
}));
vi.mock('../../src/services/organization-seat.service', () => ({
	clearSeatSelectionAndSync: vi.fn(),
	reserveSeat: vi.fn(),
	syncOrganizationSeats: vi.fn(),
}));
vi.mock('../../src/queries/project.queries', () => ({
	addProjectMember: mocks.addProjectMember,
	getProjectById: mocks.getProjectById,
}));
vi.mock('../../src/queries/user.queries', () => ({
	getUser: mocks.getUser,
}));
vi.mock('../../src/services/context-explorer-git.service', () => ({
	cleanupContextWorktree: vi.fn(),
}));
vi.mock('../../src/services/credit-grant.service', () => ({
	recordOrganizationJoinCandidate: mocks.recordOrganizationJoinCandidate,
	recordProjectJoinCandidate: mocks.recordProjectJoinCandidate,
}));
vi.mock('../../src/services/groups-config-apply.service', () => ({
	reconcileGroupsMembershipsForUser: mocks.reconcileGroupsMembershipsForUser,
}));
vi.mock('../../src/services/project-user-group-membership.service', () => ({
	addProjectMemberWithUserGroups: mocks.addProjectMemberWithUserGroups,
}));

import {
	addOrganizationMemberIfMissing,
	addProjectMember,
	putOrganizationMemberWithSeat,
} from '../../src/services/membership.service';

describe('membership service', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getOrganizationById.mockResolvedValue({ id: 'org-1' });
		mocks.getProjectById.mockResolvedValue({ id: 'project-1' });
		mocks.getUser.mockResolvedValue({ id: 'user-1' });
	});

	it('records a join candidate after adding a missing organization member', async () => {
		const member = { orgId: 'org-1', userId: 'user-1', role: 'user' as const };

		await addOrganizationMemberIfMissing(member);

		expect(mocks.addOrgMemberIfMissing).toHaveBeenCalledWith(member);
		expect(mocks.addOrgMemberIfMissing).toHaveBeenCalledTimes(1);
		expect(mocks.recordOrganizationJoinCandidate).toHaveBeenCalledWith('org-1', 'user-1');
		expect(mocks.recordOrganizationJoinCandidate).toHaveBeenCalledTimes(1);
		expect(mocks.addOrgMemberIfMissing.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.recordOrganizationJoinCandidate.mock.invocationCallOrder[0],
		);
		expect(mocks.reconcileGroupsMembershipsForUser).toHaveBeenCalledWith('user-1');
	});

	it.each([
		{ description: 'without groups', groupIds: [] },
		{ description: 'with groups', groupIds: ['analysts'] },
	])('records a join candidate after adding a project member $description', async ({ groupIds }) => {
		const member = { projectId: 'project-1', userId: 'user-1', role: 'user' as const };

		await addProjectMember(member, groupIds);

		const persistMember = groupIds.length ? mocks.addProjectMemberWithUserGroups : mocks.addProjectMember;
		if (groupIds.length) {
			expect(mocks.addProjectMemberWithUserGroups).toHaveBeenCalledWith(member, groupIds);
			expect(mocks.addProjectMember).not.toHaveBeenCalled();
		} else {
			expect(mocks.addProjectMember).toHaveBeenCalledWith(member);
			expect(mocks.addProjectMemberWithUserGroups).not.toHaveBeenCalled();
		}
		expect(persistMember).toHaveBeenCalledTimes(1);
		expect(mocks.recordProjectJoinCandidate).toHaveBeenCalledWith('project-1', 'user-1');
		expect(mocks.recordProjectJoinCandidate).toHaveBeenCalledTimes(1);
		expect(persistMember.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.recordProjectJoinCandidate.mock.invocationCallOrder[0],
		);
		expect(mocks.reconcileGroupsMembershipsForUser).toHaveBeenCalledWith('user-1');
	});

	it('keeps the role of an existing member who gets a paid seat', async () => {
		mocks.getOrgMember.mockResolvedValue({ orgId: 'org-1', userId: 'user-1', role: 'admin' });

		await expect(putOrganizationMemberWithSeat('org-1', 'user-1', 'user')).resolves.toEqual({
			userId: 'user-1',
			role: 'admin',
		});
		expect(mocks.updateOrgMemberRole).toHaveBeenCalledWith('org-1', 'user-1', 'admin');
	});
});
