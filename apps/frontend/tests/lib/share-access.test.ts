import { describe, expect, it } from 'vitest';

import {
	guestShareCandidate,
	parseInviteEmail,
	pendingGuestInvite,
	rememberShareGuests,
	shareListSections,
} from '@/lib/share-access';

describe('external share emails', () => {
	it('accepts a lowercased email and rejects anything else', () => {
		expect(parseInviteEmail(' Ada@Example.com ')).toBe('ada@example.com');
		expect(parseInviteEmail('not-an-email')).toBeNull();
		expect(parseInviteEmail('ada@')).toBeNull();
	});

	it('builds a view-only guest candidate from the email', () => {
		expect(guestShareCandidate('ada@example.com')).toEqual({
			key: 'guest:ada@example.com',
			kind: 'guest',
			id: 'ada@example.com',
			name: 'ada@example.com',
			detail: 'External',
		});
	});

	it('filters people when the search is an invite email', () => {
		const ada = { key: 'user:ada', kind: 'user' as const, id: 'ada', name: 'Ada', detail: 'ada@nao.io' };
		const invite = guestShareCandidate('client@example.com');
		const sections = shareListSections([ada, invite], 'client@example.com');
		expect(sections.people).toEqual([]);
		expect(sections.invites).toEqual([invite]);
	});

	it('still lists a person whose email matches the search', () => {
		const ada = { key: 'user:ada', kind: 'user' as const, id: 'ada', name: 'Ada', detail: 'ada@nao.io' };
		const sections = shareListSections([ada], 'ada@nao.io');
		expect(sections.people).toEqual([ada]);
		expect(sections.invites).toEqual([]);
	});

	it('offers an invite only when the email is not already in the list', () => {
		const ada = { key: 'user:ada', kind: 'user' as const, id: 'ada', name: 'Ada', detail: 'ada@nao.io' };
		expect(pendingGuestInvite('client@example.com', [ada])).toEqual(guestShareCandidate('client@example.com'));
		expect(pendingGuestInvite('ada@nao.io', [ada])).toBeNull();
		expect(pendingGuestInvite('client@example.com', [guestShareCandidate('client@example.com')])).toBeNull();
		expect(pendingGuestInvite('not-an-email', [ada])).toBeNull();
	});

	it('keeps guests listed after they are removed from the grants', () => {
		const guest = guestShareCandidate('client@example.com');
		expect(rememberShareGuests([], [guest])).toEqual([guest]);
		expect(rememberShareGuests([guest], [])).toEqual([guest]);
	});

	it('does not mix invites into people when searching a name', () => {
		const ada = { key: 'user:ada', kind: 'user' as const, id: 'ada', name: 'Ada', detail: 'ada@nao.io' };
		const invite = guestShareCandidate('client@example.com');
		const sections = shareListSections([ada, invite], 'Ada');
		expect(sections.people).toEqual([ada]);
		expect(sections.invites).toEqual([]);
	});
});
