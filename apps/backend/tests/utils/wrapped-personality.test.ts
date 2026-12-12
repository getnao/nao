import { describe, expect, it } from 'vitest';

import type { ActivityPrompt } from '../../src/queries/wrapped.queries';
import { EMPTY_MEMBER_SIGNALS, type MemberSignals } from '../../src/types/wrapped';
import { assignPersonalities, measurePersonality, type PersonalityActivity } from '../../src/utils/wrapped-personality';

const SEED = 'wrapped-2026';

describe('measurePersonality', () => {
	it('reads days, evenings and weekends in the org time zone', () => {
		const measure = measurePersonality(
			activity('night-owl', {
				prompts: [
					prompt('c1', '2026-03-06T22:30:00Z'),
					prompt('c1', '2026-03-07T00:45:00Z'),
					prompt('c2', '2026-03-08T09:00:00Z'),
				],
			}),
			'Europe/Paris',
		);

		expect(measure.features).toMatchObject({
			n_msgs: 3,
			n_chats: 2,
			msgs_per_chat: 1.5,
			active_weeks: 1,
			days_per_active_week: 3,
			weekend_active_days: 2,
			evening_share: 2 / 3,
			tenure_days: 2,
		});
		expect(measure.facts).toMatchObject({ oneMessageChats: 1, longestStreak: 3, latestNightTime: '01:45' });
	});
});

describe('assignPersonalities', () => {
	it('ranks the chart against nao Cloud users and shows its headline stat', () => {
		const charts = assign([activity('detective', { tables: 11 })]);

		expect(charts.get('detective')).toMatchObject({
			id: 'scatter',
			title: 'The Detective',
			topPct: 13,
			stat: { value: '11', label: 'different tables explored' },
			teammates: 0,
		});
	});

	it('varies the charts of members with the same options, whatever their order', () => {
		const twins = ['twin-a', 'twin-b'].map((userId) =>
			activity(userId, { tables: 11, signals: { ...EMPTY_MEMBER_SIGNALS, downloads: 3 } }),
		);

		const charts = assign(twins);

		expect(new Set([...charts.values()].map((chart) => chart.id))).toEqual(new Set(['scatter', 'table']));
		expect(assign([...twins].reverse())).toEqual(charts);
	});

	it('gives the Basic bar chart to members who qualify for nothing, with the others who share it', () => {
		const charts = assign([activity('newcomer'), activity('another-newcomer')]);

		expect(charts.get('newcomer')).toMatchObject({
			id: 'bar',
			title: 'The Basic',
			topPct: null,
			stat: { value: 'March 2', label: 'first question this year' },
			teammates: 1,
		});
	});
});

function assign(activities: PersonalityActivity[]) {
	return assignPersonalities(
		activities.map((member) => measurePersonality(member, 'UTC')),
		SEED,
	);
}

function activity(
	userId: string,
	overrides: Partial<Omit<PersonalityActivity, 'signals'>> & { signals?: MemberSignals } = {},
): PersonalityActivity {
	return {
		userId,
		prompts: [prompt('chat', '2026-03-02T10:00:00Z', userId)],
		promptTexts: ['how many orders?'],
		tables: 0,
		clarifications: 0,
		signals: EMPTY_MEMBER_SIGNALS,
		...overrides,
	};
}

function prompt(chatId: string, createdAt: string, userId = 'member'): ActivityPrompt {
	return { userId, chatId, createdAt: new Date(createdAt), source: 'web' };
}
