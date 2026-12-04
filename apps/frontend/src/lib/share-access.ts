import type { ShareRole, Visibility } from '@nao/shared/types';

export type ShareSubjectKind = 'user' | 'group' | 'guest';

export interface ShareCandidate {
	key: string;
	kind: ShareSubjectKind;
	id: string;
	name: string;
	detail: string;
}

export interface ShareGrant extends ShareCandidate {
	role: ShareRole;
}

export interface ShareSelection {
	userIds: string[];
	groupIds: string[];
}

export interface ShareOwner {
	id: string;
	name: string;
	email: string;
}

export interface GeneralAccess {
	visibility: Visibility;
	projectRole: ShareRole;
}

export function shareSubjectKey(kind: ShareSubjectKind, id: string): string {
	return `${kind}:${id}`;
}

export function parseInviteEmail(value: string): string | null {
	const email = value.trim().toLowerCase();
	if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
		return null;
	}
	return email;
}

export function guestShareCandidate(email: string): ShareCandidate {
	return {
		key: shareSubjectKey('guest', email),
		kind: 'guest',
		id: email,
		name: email,
		detail: 'External',
	};
}

/** An email in the search becomes an invite unless that person is already in the list. */
export function pendingGuestInvite(search: string, rows: ShareCandidate[]): ShareCandidate | null {
	const email = parseInviteEmail(search);
	if (!email) {
		return null;
	}
	if (rows.some((row) => row.kind === 'guest' && row.name === email)) {
		return null;
	}
	if (rows.some((row) => row.kind === 'user' && row.detail.trim().toLowerCase() === email)) {
		return null;
	}
	return guestShareCandidate(email);
}

/** Guests stay listed after you uncheck them, like project members. */
export function rememberShareGuests(seen: ShareCandidate[], grants: ShareCandidate[]): ShareCandidate[] {
	const byKey = new Map(seen.filter((row) => row.kind === 'guest').map((row) => [row.key, row]));
	for (const grant of grants) {
		if (grant.kind === 'guest') {
			byKey.set(grant.key, grant);
		}
	}
	return [...byKey.values()];
}

/** Groups, people and invites stay in their own sections, all filtered by the same search. */
export function shareListSections(
	rows: ShareCandidate[],
	search: string,
): { groups: ShareCandidate[]; people: ShareCandidate[]; invites: ShareCandidate[] } {
	return {
		groups: filterShareCandidates(
			rows.filter((row) => row.kind === 'group'),
			search,
		),
		people: filterShareCandidates(
			rows.filter((row) => row.kind === 'user'),
			search,
		),
		invites: filterShareCandidates(
			rows.filter((row) => row.kind === 'guest'),
			search,
		),
	};
}

function filterShareCandidates(candidates: ShareCandidate[], search: string): ShareCandidate[] {
	const query = search.trim().toLowerCase();
	if (!query) {
		return candidates;
	}
	return candidates.filter(
		(candidate) => candidate.name.toLowerCase().includes(query) || candidate.detail.toLowerCase().includes(query),
	);
}

export function toShareSelection(items: Pick<ShareCandidate, 'kind' | 'id'>[]): ShareSelection {
	return {
		userIds: items.filter((item) => item.kind === 'user').map((item) => item.id),
		groupIds: items.filter((item) => item.kind === 'group').map((item) => item.id),
	};
}

export function toggleKey(keys: Set<string>, key: string): Set<string> {
	const next = new Set(keys);
	if (next.has(key)) {
		next.delete(key);
	} else {
		next.add(key);
	}
	return next;
}

export function formatMemberCount(memberCount: number): string {
	return `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`;
}
