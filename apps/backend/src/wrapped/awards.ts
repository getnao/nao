import type { MessageSource } from '../types/chat';
import type { PersonalityMeasure } from './personality';
import type { WrappedAward, WrappedMemberStats } from './types';
import type { ActivityPrompt } from './wrapped.queries';

/**
 * The crown slides: every member is ranked inside the org on each category below. A member gets the categories they
 * lead alone, keeping the widest lead, or else their best placing: one crown slide each, for nearly everyone.
 * Members tied on a value share the lower rank: a shared first place is no crown.
 * Titles stay gender neutral: nothing tells us who is a king or a queen.
 */

export interface AwardMember {
	userId: string;
	stats: WrappedMemberStats;
	measure: PersonalityMeasure;
	prompts: ActivityPrompt[];
	tokens: number;
	politeness: number | null;
}

interface AwardCategory {
	title: string[];
	/** Completes "Top 12% in …" for a member who does not lead. */
	podium: string;
	/** `{n}` is replaced by the value. */
	sub: string;
	/** Zero keeps the member out of the running. */
	value: (member: AwardMember) => number;
	format?: (value: number) => number | string;
	rankAmongParticipants?: boolean;
}

interface Placing {
	category: AwardCategory;
	rank: number;
	/** How far ahead of the next member a leader is, or how close to the leader a runner-up is. */
	margin: number;
	order: number;
}

const BOARD_SIZE = 4;
const CHANNELS: [MessageSource, string, string[]][] = [
	['web', 'the web app', ['Ruler of', 'the web app']],
	['slack', 'Slack', ['Slack', 'royalty']],
	['teams', 'Teams', ['Teams', 'royalty']],
	['telegram', 'Telegram', ['Telegram', 'royalty']],
	['mattermost', 'Mattermost', ['Mattermost', 'royalty']],
	['discord', 'Discord', ['Discord', 'royalty']],
	['whatsapp', 'WhatsApp', ['WhatsApp', 'royalty']],
];

/** In the order ties between categories are broken. */
const CATEGORIES: AwardCategory[] = [
	{
		title: ['Ruler of', 'automation'],
		podium: 'automation runs',
		sub: '{n} automation runs worked for you.',
		value: (member) => member.measure.signals.automationRuns,
	},
	{
		title: ['Ruler of', 'questions'],
		podium: 'messages',
		sub: '{n} messages sent to nao.',
		value: (member) => member.stats.messages,
	},
	{
		title: ['Most', 'expensive'],
		podium: 'tokens burned',
		sub: '{n} tokens burned. Worth it.',
		value: (member) => member.tokens,
		format: compactNumber,
	},
	{
		title: ['Most', 'read'],
		podium: 'story views',
		sub: '{n} views on your stories.',
		value: (member) => member.measure.signals.storyViews,
	},
	{
		title: ['Royal', 'storyteller'],
		podium: 'stories created',
		sub: '{n} stories created.',
		value: (member) => member.measure.signals.stories,
	},
	{
		title: ['Bug', 'hunter'],
		podium: 'errors faced',
		sub: '{n} errors faced. None of them stopped you.',
		value: (member) => member.measure.signals.toolErrors,
	},
	{
		title: ['Ruler of', 'MCP'],
		podium: 'MCP usage',
		sub: '{n} calls to nao from your other AI tools.',
		value: (member) => member.measure.signals.mcpCalls + countSource(member, 'mcp'),
	},
	...CHANNELS.map(
		([source, name, title]): AwardCategory => ({
			title,
			podium: `${name.replace(/^the /, '')} questions`,
			sub: `{n} questions asked from ${name}.`,
			value: (member) => countSource(member, source),
		}),
	),
	{
		title: ['Unbroken', 'streak'],
		podium: 'streaks',
		sub: '{n} days in a row on nao.',
		value: (member) => member.measure.facts.longestStreak,
	},
	{
		title: ['Ruler of', 'the night'],
		podium: 'late questions',
		sub: '{n} questions after 7pm.',
		value: (member) => Math.round((member.measure.features.evening_share ?? 0) * member.stats.messages),
	},
	{
		title: ['Weekend', 'royalty'],
		podium: 'weekend days',
		sub: '{n} weekend days on nao.',
		value: (member) => member.measure.facts.weekendDays,
	},
	{
		title: ['Grand', 'explorer'],
		podium: 'tables explored',
		sub: '{n} different tables queried.',
		value: (member) => member.measure.features.n_tables ?? 0,
	},
	{
		title: ['Biggest', 'audience'],
		podium: 'readers',
		sub: '{n} people read your stories.',
		value: (member) => member.measure.signals.storyViewers,
	},
	{
		title: ['Most', 'polite'],
		podium: 'politeness',
		sub: 'A politeness score of {n} out of 100.',
		value: (member) => member.politeness ?? 0,
		format: Math.round,
		rankAmongParticipants: true,
	},
	{
		title: ['Ruler of', 'SQL'],
		podium: 'SQL queries',
		sub: '{n} SQL queries run.',
		value: (member) => member.stats.sqlQueries,
	},
	{
		title: ['Royal', 'perfectionist'],
		podium: 'story versions',
		sub: '{n} versions of your stories.',
		value: (member) => member.measure.signals.storyVersions,
	},
	{
		title: ['Ruler of', 'downloads'],
		podium: 'downloads',
		sub: '{n} results downloaded.',
		value: (member) => member.measure.signals.downloads,
	},
	{
		title: ['Royal', 'critic'],
		podium: 'answers rated',
		sub: '{n} answers rated.',
		value: (member) => member.measure.signals.feedback,
	},
];

export function pickAwards(members: AwardMember[], userNames: Map<string, string>): Map<string, WrappedAward[]> {
	const standings = CATEGORIES.map((category) => standingsOf(category, members));
	return new Map(
		members.map((member) => {
			const placings = standings.flatMap((ranked, order) => placingOf(CATEGORIES[order], ranked, member, order));
			return [member.userId, chooseAwards(placings, standings, member.userId, userNames, members.length)];
		}),
	);
}

/** The category the member leads by the widest margin, otherwise their best placing. */
function chooseAwards(
	placings: Placing[],
	standings: [string, number][][],
	userId: string,
	userNames: Map<string, string>,
	orgSize: number,
): WrappedAward[] {
	const byMargin = (a: Placing, b: Placing) => b.margin - a.margin || a.order - b.order;
	const leads = placings.filter((placing) => placing.rank === 1).sort(byMargin);
	const chosen = leads.length
		? leads.slice(0, 1)
		: placings.sort((a, b) => a.rank - b.rank || byMargin(a, b)).slice(0, 1);
	return chosen.map((placing) => {
		const { category, rank } = placing;
		const ranked = standings[placing.order];
		const format = category.format ?? ((value: number) => value);
		const population = category.rankAmongParticipants ? ranked.length : orgSize;
		return {
			title: rank === 1 ? category.title : [`Top ${topPercent(rank, population)}%`, `in ${category.podium}`],
			sub: category.sub,
			value: format(ranked.find(([member]) => member === userId)?.[1] ?? 0),
			board: leaderboard(ranked, userNames, userId, rank, format),
			bg: 'trails',
		};
	});
}

function topPercent(rank: number, population: number): number {
	return Math.max(1, Math.ceil((100 * rank) / population));
}

/** Members in the running, best first. */
function standingsOf(category: AwardCategory, members: AwardMember[]): [string, number][] {
	return members
		.map((member): [string, number] => [member.userId, category.value(member)])
		.filter(([, value]) => value > 0)
		.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

function placingOf(category: AwardCategory, ranked: [string, number][], member: AwardMember, order: number): Placing[] {
	const mine = ranked.find(([userId]) => userId === member.userId)?.[1];
	if (mine === undefined) {
		return [];
	}
	const others = ranked.filter(([userId]) => userId !== member.userId).map(([, value]) => value);
	const rank = 1 + others.filter((value) => value >= mine).length;
	return [{ category, rank, margin: margin(mine, rank === 1 ? others[0] : ranked[0][1]), order }];
}

/** A leader's value over the runner-up's, or a runner-up's over the leader's: bigger is more impressive. */
function margin(mine: number, reference: number | undefined): number {
	if (reference === undefined || reference === 0) {
		return Number.POSITIVE_INFINITY;
	}
	return mine / reference;
}

/** The top four, the member always among them: below the top three they take the last row, with their real rank. */
function leaderboard(
	ranked: [string, number][],
	userNames: Map<string, string>,
	me: string,
	myRank: number,
	format: (value: number) => number | string,
): WrappedAward['board'] {
	const top = ranked.slice(0, BOARD_SIZE);
	const mine = ranked.find(([userId]) => userId === me);
	if (mine && !top.some(([userId]) => userId === me)) {
		top[top.length - 1] = mine;
	}
	return top.map(([userId, value]) =>
		userId === me
			? ['You', format(value), true, myRank]
			: [firstName(userNames.get(userId) ?? 'Someone'), format(value), false, rankOfValue(ranked, value)],
	);
}

/** Tied members share the lower rank, matching `placingOf`. */
function rankOfValue(ranked: [string, number][], value: number): number {
	return ranked.filter(([, candidate]) => candidate >= value).length;
}

function countSource(member: AwardMember, source: MessageSource): number {
	return member.prompts.filter((prompt) => (prompt.source ?? 'web') === source).length;
}

function compactNumber(value: number): string {
	return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

function firstName(name: string): string {
	return name.trim().split(/\s+/)[0] || 'Someone';
}
