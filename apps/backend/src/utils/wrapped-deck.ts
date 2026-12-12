import type { ActivityPrompt, ChatTokens, StoryViews, ToolCall } from '../queries/wrapped.queries';
import type { MessageSource } from '../types/chat';
import {
	type MemberSignals,
	WRAPPED_RANK_METRICS,
	type WrappedAward,
	type WrappedDeck,
	type WrappedMemberStats,
	type WrappedPersonality,
	type WrappedRankMetric,
} from '../types/wrapped';
import { measurePersonality, type PersonalityMeasure } from './wrapped-personality';
import type { PoliteKind, PolitenessBreakdown, TopWord } from './wrapped-scoring';
import { extractColumns, extractTables } from './wrapped-sql';

/** The organization's activity in the window, shared by every member's deck. */
export interface OrgWrappedInputs {
	year: number;
	timeZone: string;
	/** Months of the year the decks cover, from January. */
	monthCount: number;
	prompts: ActivityPrompt[];
	toolCalls: ToolCall[];
	chatTokens: ChatTokens[];
	automationRuns: Map<string, number>;
	chatTitles: Map<string, string>;
	userNames: Map<string, string>;
}

export interface MemberWrappedInputs {
	userId: string;
	stats: WrappedMemberStats;
	stories: StoryViews[];
	politeness: PolitenessBreakdown;
	topWord: TopWord | null;
	personality: WrappedPersonality;
	awards: WrappedAward[];
}

/** The org inputs indexed once, so building hundreds of decks does not scan the whole org for each. */
export interface OrgActivity extends OrgWrappedInputs {
	promptsByUser: Map<string, ActivityPrompt[]>;
	callsByChat: Map<string, ToolCall[]>;
	tablesByOwner: Map<string, string[]>;
	tokensByUser: Map<string, number>;
}

const HEAT_FIRST_HOUR = 8;
const HEAT_SLOT_HOURS = 2;
const HEAT_SLOTS = 6;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];
const CHANNEL_NAMES: Partial<Record<MessageSource, string>> = {
	web: 'UI',
	slack: 'Slack',
	mcp: 'MCP',
	teams: 'Teams',
	telegram: 'Telegram',
	mattermost: 'Mattermost',
	discord: 'Discord',
	whatsapp: 'WhatsApp',
};
const POLITE_WORDS: Record<PoliteKind, string> = {
	gratitude: 'thanks',
	courtesy: 'please',
	greeting: 'hello',
	praise: 'bravo',
	apology: 'sorry',
	warmth: '❤',
};
/** Headline titles span at most two lines of the slide. */
const MAX_TITLE_LENGTH = 34;

export function indexOrgActivity(inputs: OrgWrappedInputs): OrgActivity {
	const chatOwners = ownerOfEachChat(inputs.prompts);
	const tablesByOwner = new Map<string, string[]>();
	for (const call of inputs.toolCalls) {
		const owner = chatOwners.get(call.chatId);
		const sql = call.toolName === 'execute_sql' ? readString(call.toolInput, 'sql_query') : null;
		if (owner && sql) {
			const tables = tablesByOwner.get(owner) ?? [];
			tables.push(...extractTables(sql));
			tablesByOwner.set(owner, tables);
		}
	}
	const tokensByUser = new Map<string, number>();
	for (const chat of inputs.chatTokens) {
		const owner = chatOwners.get(chat.chatId) ?? chat.userId;
		tokensByUser.set(owner, (tokensByUser.get(owner) ?? 0) + chat.tokens);
	}
	return {
		...inputs,
		promptsByUser: groupBy(inputs.prompts, (prompt) => prompt.userId),
		callsByChat: groupBy(inputs.toolCalls, (call) => call.chatId),
		tablesByOwner,
		tokensByUser,
	};
}

export function assembleWrappedDeck(org: OrgActivity, member: MemberWrappedInputs): WrappedDeck {
	const myPrompts = org.promptsByUser.get(member.userId) ?? [];
	const myChatIds = new Set(myPrompts.map((prompt) => prompt.chatId));
	const myCalls = [...myChatIds].flatMap((chatId) => org.callsByChat.get(chatId) ?? []);
	const mySql = sqlTexts(myCalls);
	const tables = rankCounts(mySql.flatMap(extractTables));
	const moments = myPrompts.map((prompt) => localMoment(prompt.createdAt, org.timeZone));
	const months = tally(
		moments.map((moment) => moment.month),
		12,
	).slice(0, org.monthCount);
	const { userId, stats } = member;

	return {
		year: org.year,
		firstName: firstName(org.userNames.get(userId) ?? ''),
		messages: stats.messages,
		conversations: stats.conversations,
		sqlQueries: stats.sqlQueries,
		hours: stats.hours,
		...bestRank(stats),
		data: [
			['Tables', tables.slice(0, 3)],
			['Columns', rankCounts(mySql.flatMap(extractColumns)).slice(0, 2)],
			['Charted metrics', rankCounts(chartTitles(myCalls)).slice(0, 2)],
		],
		nice: buildNice(member.politeness, member.topWord),
		story: buildStory(member.stories),
		inv: buildInvestigation(myPrompts, myCalls, org.chatTitles),
		rhythm: buildRhythm(myPrompts, moments, months),
		awards: member.awards,
		partner: buildPartner(org, userId, tables),
		chart: member.personality,
		topTable: tables[0]?.[0] ?? '—',
	};
}

/** What the member's chart is picked from: their prompts, tables and clarifying questions, plus the SQL signals. */
export function measureMember(
	org: OrgActivity,
	userId: string,
	promptTexts: string[],
	signals: MemberSignals,
): PersonalityMeasure {
	const prompts = org.promptsByUser.get(userId) ?? [];
	const chatIds = new Set(prompts.map((prompt) => prompt.chatId));
	const calls = [...chatIds].flatMap((chatId) => org.callsByChat.get(chatId) ?? []);
	return measurePersonality(
		{
			userId,
			prompts,
			promptTexts,
			tables: new Set(sqlTexts(calls).flatMap(extractTables)).size,
			clarifications: calls.filter((call) => call.toolName === 'clarification').length,
			signals: { ...signals, automationRuns: org.automationRuns.get(userId) ?? 0 },
		},
		org.timeZone,
	);
}

/** The metric the member ranks best on, so their top % is the most flattering one. */
function bestRank(stats: WrappedMemberStats): { topPct: number; topBy: WrappedRankMetric } {
	const topBy = WRAPPED_RANK_METRICS.reduce((best, metric) =>
		stats.topPct[metric] < stats.topPct[best] ? metric : best,
	);
	return { topPct: Math.max(1, stats.topPct[topBy]), topBy };
}

function ownerOfEachChat(prompts: ActivityPrompt[]): Map<string, string> {
	return new Map(prompts.map((prompt) => [prompt.chatId, prompt.userId]));
}

function sqlTexts(calls: ToolCall[]): string[] {
	return calls
		.filter((call) => call.toolName === 'execute_sql')
		.map((call) => readString(call.toolInput, 'sql_query'))
		.filter((sql): sql is string => !!sql);
}

function chartTitles(calls: ToolCall[]): string[] {
	return calls
		.filter((call) => call.toolName === 'display_chart')
		.map((call) => readString(call.toolInput, 'title'))
		.filter((title): title is string => !!title);
}

function buildNice(politeness: PolitenessBreakdown, topWord: TopWord | null): WrappedDeck['nice'] {
	const score = Math.round(politeness.score);
	const chips = (Object.entries(politeness.politeKinds) as [PoliteKind, number][])
		.filter(([, prompts]) => prompts > 0)
		.sort((a, b) => b[1] - a[1])
		.slice(0, 3)
		.map(([kind, prompts]): [string, number] => [POLITE_WORDS[kind], prompts]);
	return { score, verdict: politenessVerdict(score), word: [topWord?.word ?? 'data', topWord?.count ?? 0], chips };
}

function politenessVerdict(score: number): string {
	if (score >= 80) {
		return 'Kind';
	}
	if (score >= 65) {
		return 'Polite';
	}
	return score >= 50 ? 'Direct' : 'Blunt';
}

function buildStory(stories: StoryViews[]): WrappedDeck['story'] {
	const [top, ...others] = stories.filter((story) => story.views > 0);
	if (!top) {
		return null;
	}
	return {
		title: shortTitle(top.title),
		views: top.views,
		others: others.slice(0, 2).map((story): [string, number] => [shortTitle(story.title), story.views]),
	};
}

function buildInvestigation(
	prompts: ActivityPrompt[],
	calls: ToolCall[],
	chatTitles: Map<string, string>,
): WrappedDeck['inv'] {
	const queriesByChat = rankCounts(
		calls.filter((call) => call.toolName === 'execute_sql').map((call) => call.chatId),
	);
	const [top, ...others] = queriesByChat;
	if (!top) {
		return null;
	}
	const titleOf = (chatId: string) => shortTitle(chatTitles.get(chatId) ?? 'Untitled chat');
	return {
		title: titleOf(top[0]),
		queries: top[1],
		messages: prompts.filter((prompt) => prompt.chatId === top[0]).length,
		others: others.slice(0, 2).map(([chatId, queries]): [string, number] => [titleOf(chatId), queries]),
	};
}

function buildRhythm(prompts: ActivityPrompt[], moments: LocalMoment[], months: number[]): WrappedDeck['rhythm'] {
	const heat = Array.from({ length: HEAT_SLOTS }, () => Array<number>(7).fill(0));
	for (const { weekday, hour } of moments) {
		const slot = Math.floor((hour - HEAT_FIRST_HOUR) / HEAT_SLOT_HOURS);
		if (slot >= 0 && slot < HEAT_SLOTS) {
			heat[slot][weekday]++;
		}
	}
	const busiestHeat = Math.max(1, ...heat.flat());
	return {
		peakDay:
			WEEKDAYS[
				indexOfMax(
					tally(
						moments.map((moment) => moment.weekday),
						7,
					),
				)
			],
		peakHour: indexOfMax(
			tally(
				moments.map((moment) => moment.hour),
				24,
			),
		),
		busiest: MONTHS[indexOfMax(months)],
		heat: heat.map((row) => row.map((value) => Math.round((100 * value) / busiestHeat) / 100)),
		months,
		channels: channelShares(prompts),
	};
}

function channelShares(prompts: ActivityPrompt[]): [string, number][] {
	const bySource = rankCounts(prompts.map((prompt) => CHANNEL_NAMES[prompt.source ?? 'web'] ?? 'UI'));
	const top = bySource.slice(0, 3);
	const rest = bySource.slice(3).reduce((total, [, value]) => total + value, 0);
	if (rest > 0 && top.length === 3) {
		top[2] = ['Other', top[2][1] + rest];
	}
	return toPercentages(top);
}

/** The colleague who queried the most of the user's tables. */
function buildPartner(org: OrgActivity, me: string, myTables: [string, number][]): WrappedDeck['partner'] {
	const mine = new Map(myTables);
	let best: { userId: string; shared: [string, number][] } | null = null;
	for (const [userId, tables] of org.tablesByOwner) {
		if (userId === me) {
			continue;
		}
		const shared = rankCounts(tables).filter(([table]) => mine.has(table));
		if (shared.length > (best?.shared.length ?? 0)) {
			best = { userId, shared };
		}
	}
	if (!best) {
		return null;
	}
	const topTable = best.shared.reduce((a, b) =>
		Math.min(b[1], mine.get(b[0]) ?? 0) > Math.min(a[1], mine.get(a[0]) ?? 0) ? b : a,
	);
	return {
		name: org.userNames.get(best.userId) ?? 'A colleague',
		tables: best.shared.length,
		topTable: topTable[0],
	};
}

interface LocalMoment {
	weekday: number;
	hour: number;
	month: number;
}

const momentFormatters = new Map<string, Intl.DateTimeFormat>();

function localMoment(date: Date, timeZone: string): LocalMoment {
	let formatter = momentFormatters.get(timeZone);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat('en-US', {
			timeZone,
			weekday: 'short',
			hour: 'numeric',
			hourCycle: 'h23',
			month: 'numeric',
		});
		momentFormatters.set(timeZone, formatter);
	}
	const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
	return {
		weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday),
		hour: Number(parts.hour) % 24,
		month: Number(parts.month) - 1,
	};
}

function toPercentages(entries: [string, number][]): [string, number][] {
	const total = entries.reduce((sum, [, value]) => sum + value, 0);
	if (total === 0) {
		return [];
	}
	const shares = entries.map(([label, value]): [string, number] => [label, Math.round((100 * value) / total)]);
	shares[0][1] += 100 - shares.reduce((sum, [, value]) => sum + value, 0);
	return shares;
}

function rankCounts(values: string[]): [string, number][] {
	return [...countBy(values).entries()].sort((a, b) => b[1] - a[1]);
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const item of items) {
		const key = keyOf(item);
		const group = groups.get(key);
		if (group) {
			group.push(item);
		} else {
			groups.set(key, [item]);
		}
	}
	return groups;
}

function countBy(values: string[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const value of values) {
		counts.set(value, (counts.get(value) ?? 0) + 1);
	}
	return counts;
}

function tally(values: number[], size: number): number[] {
	const counts = Array<number>(size).fill(0);
	for (const value of values) {
		if (value >= 0 && value < size) {
			counts[value]++;
		}
	}
	return counts;
}

function indexOfMax(values: number[]): number {
	return values.reduce((best, value, index) => (value > values[best] ? index : best), 0);
}

/** Cuts at a word boundary and adds an ellipsis. */
function shortTitle(title: string): string {
	const trimmed = title.trim();
	if (trimmed.length <= MAX_TITLE_LENGTH) {
		return trimmed;
	}
	const cut = trimmed.slice(0, MAX_TITLE_LENGTH + 1);
	const lastSpace = cut.lastIndexOf(' ');
	return `${(lastSpace > MAX_TITLE_LENGTH / 2 ? cut.slice(0, lastSpace) : cut.slice(0, MAX_TITLE_LENGTH)).replace(/[\s:,;.\-–—+]+$/, '')}…`;
}

function firstName(name: string): string {
	return name.trim().split(/\s+/)[0] || 'You';
}

function readString(input: unknown, key: string): string | null {
	const value = input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : null;
	return typeof value === 'string' && value.trim() ? value : null;
}
