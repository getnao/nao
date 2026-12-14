import type { MessageSource } from '../types/chat';
import { measurePersonality, type PersonalityMeasure } from './personality';
import { type PoliteKind, type PolitenessBreakdown, politenessVerdict, type TopWord } from './scoring';
import { extractColumns, extractTables } from './sql';
import {
	type MemberSignals,
	WRAPPED_RANK_METRICS,
	type WrappedAward,
	type WrappedDeck,
	type WrappedMemberStats,
	type WrappedPartner,
	type WrappedPersonality,
	type WrappedRankMetric,
} from './types';
import type { ActivityPrompt, ChatTokens, StoryViews, ToolCall } from './wrapped.queries';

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
	nicerThanPercent: number | null;
	topWord: TopWord | null;
	personality: WrappedPersonality;
	awards: WrappedAward[];
	partner: WrappedPartner | null;
}

/** The org inputs indexed once, so building hundreds of decks does not scan the whole org for each. */
export interface OrgActivity extends OrgWrappedInputs {
	promptsByUser: Map<string, ActivityPrompt[]>;
	callsByUser: Map<string, ToolCall[]>;
	favouritesByUser: Map<string, DataFavourites>;
	tokensByUser: Map<string, number>;
}

interface DataFavourites {
	tables: [string, number][];
	sections: WrappedDeck['data'];
	tableUsage?: WrappedDeck['tableUsage'];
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
const POLITE_LABELS: Record<PoliteKind, string> = {
	gratitude: 'Gratitude',
	courtesy: 'Courtesy',
	greeting: 'Greetings',
	praise: 'Praise',
	apology: 'Apologies',
	warmth: 'Warmth',
};
/** Headline titles span at most two lines of the slide. */
const MAX_TITLE_LENGTH = 34;

export function indexOrgActivity(inputs: OrgWrappedInputs): OrgActivity {
	const chatOwners = ownerOfEachChat(inputs.prompts);
	const callsByUser = groupBy(inputs.toolCalls, (call) => call.userId);
	const favouritesByUser = new Map<string, DataFavourites>();
	for (const [userId, calls] of callsByUser) {
		favouritesByUser.set(userId, dataFavourites(calls, inputs));
	}
	const tokensByUser = new Map<string, number>();
	for (const chat of inputs.chatTokens) {
		const owner = chatOwners.get(chat.chatId) ?? chat.userId;
		tokensByUser.set(owner, (tokensByUser.get(owner) ?? 0) + chat.tokens);
	}
	return {
		...inputs,
		promptsByUser: groupBy(inputs.prompts, (prompt) => prompt.userId),
		callsByUser,
		favouritesByUser,
		tokensByUser,
	};
}

export function assembleWrappedDeck(org: OrgActivity, member: MemberWrappedInputs): WrappedDeck {
	const myPrompts = org.promptsByUser.get(member.userId) ?? [];
	const myCalls = org.callsByUser.get(member.userId) ?? [];
	const favourites = org.favouritesByUser.get(member.userId);
	const tables = favourites?.tables ?? [];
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
		data: favourites?.sections ?? [],
		tableUsage: favourites?.tableUsage,
		nice: buildNice(member),
		story: buildStory(member.stories),
		inv: buildInvestigation(myPrompts, myCalls, org.chatTitles),
		rhythm: buildRhythm(myPrompts, moments, months),
		awards: member.awards,
		partner: member.partner,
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
	const calls = org.callsByUser.get(userId) ?? [];
	return measurePersonality(
		{
			userId,
			prompts,
			promptTexts,
			tables: org.favouritesByUser.get(userId)?.tables.length ?? 0,
			clarifications: calls.filter((call) => call.toolName === 'clarification').length,
			signals: { ...signals, automationRuns: org.automationRuns.get(userId) ?? 0 },
		},
		org.timeZone,
	);
}

/**
 * The metric the member ranks best on, so their standing is the most flattering one. Metrics they never used are
 * skipped: in an org where nobody ran SQL, everyone would tie first on it.
 */
function bestRank(stats: WrappedMemberStats): { topPct: number; topRank: number; topBy: WrappedRankMetric } {
	const used = WRAPPED_RANK_METRICS.filter((metric) => stats[metric] > 0);
	const topBy = (used.length > 0 ? used : WRAPPED_RANK_METRICS).reduce((best, metric) =>
		stats.rank[metric] < stats.rank[best] ||
		(stats.rank[metric] === stats.rank[best] && stats.topPct[metric] < stats.topPct[best])
			? metric
			: best,
	);
	return { topPct: Math.max(1, stats.topPct[topBy]), topRank: stats.rank[topBy], topBy };
}

function ownerOfEachChat(prompts: ActivityPrompt[]): Map<string, string> {
	return new Map(prompts.map((prompt) => [prompt.chatId, prompt.userId]));
}

function dataFavourites(calls: ToolCall[], org: OrgWrappedInputs): DataFavourites {
	const queries = [];
	const semantic: unknown[] = [];
	const charts: unknown[] = [];
	for (const { toolName, toolInput, chatId, createdAt } of calls) {
		if (toolName === 'execute_sql') {
			const sql = readString(toolInput, 'sql_query');
			if (sql) {
				queries.push({ chatId, createdAt, tables: extractTables(sql), columns: extractColumns(sql) });
			}
		} else if (toolName === 'execute_semantic_query') {
			semantic.push(toolInput);
		} else if (toolName === 'display_chart' && readString(toolInput, 'chart_type') !== 'table') {
			charts.push(toolInput);
		}
	}

	const tables = rankCounts(queries.flatMap((query) => query.tables));
	const sections: WrappedDeck['data'] = [
		['Tables', tables.slice(0, 3)],
		['Metrics', topFields(semantic, 'metrics')],
		['Dimensions', topFields(semantic, 'group_by')],
		['Measures', topFields(charts.filter(plotsMeasures), 'series')],
		['Breakdowns', topFields(charts, 'breakdown_key')],
		['Chart types', topFields(charts, 'chart_type')],
		['Charts', topFields(charts, 'title')],
		['Columns', rankCounts(queries.flatMap((query) => query.columns)).slice(0, 2)],
	];
	const favourites: DataFavourites = { tables, sections: sections.filter(([, rows]) => rows.length > 0) };
	if (!tables.length) {
		return favourites;
	}

	const top = tables[0][0];
	const uses = queries.filter((query) => query.tables.includes(top));
	const paired = uses.flatMap((query) => query.tables.filter((table) => table !== top));
	favourites.tableUsage = {
		distinctTables: tables.length,
		chats: new Set(uses.map((query) => query.chatId)).size,
		months: tally(
			uses.map((query) => localMoment(query.createdAt, org.timeZone).month),
			12,
		).slice(0, org.monthCount),
		pairedWith: rankCounts(paired)[0] ?? null,
	};
	return favourites;
}

/** A repeated series or metric only counts once per chart or query. */
function topFields(inputs: unknown[], key: string): [string, number][] {
	const names = inputs.flatMap((input) => {
		const fields = fieldNames(input, key)
			.filter((value): value is string => typeof value === 'string')
			.map((value) => value.trim())
			.filter((value) => value && !value.includes('{{'));
		return [...new Set(fields)];
	});
	return rankCounts(names).slice(0, 2);
}

/**
 * A chart's series are measures when it has a breakdown or a single series. Several series without a breakdown are
 * often the values of a column pivoted in SQL, such as one series per person.
 */
function plotsMeasures(chart: unknown): boolean {
	return !!readString(chart, 'breakdown_key') || fieldNames(chart, 'series').length === 1;
}

function fieldNames(input: unknown, key: string): unknown[] {
	if (key === 'breakdown_key') {
		return [readString(input, key) ?? readString(input, 'x_axis_key')];
	}
	const value = input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : null;
	if (!Array.isArray(value)) {
		return [value];
	}
	return key === 'series' ? value.map((item) => readString(item, 'label') ?? readString(item, 'data_key')) : value;
}

function buildNice({ politeness, topWord, nicerThanPercent }: MemberWrappedInputs): WrappedDeck['nice'] {
	if (politeness.prompts === 0) {
		return null;
	}
	const score = Math.round(politeness.score);
	const chips = (Object.entries(politeness.politeKinds) as [PoliteKind, number][])
		.filter(([, prompts]) => prompts > 0)
		.sort((a, b) => b[1] - a[1])
		.slice(0, 3)
		.map(([kind, prompts]): [string, number] => [POLITE_LABELS[kind], prompts]);
	return {
		score,
		verdict: politenessVerdict(score),
		nicerThanPercent,
		word: topWord ? [topWord.word, topWord.count] : null,
		chips,
	};
}

function buildStory(stories: StoryViews[]): WrappedDeck['story'] {
	const [top, ...others] = stories.filter((story) => story.views > 0);
	if (!top) {
		return null;
	}
	return {
		id: top.id,
		custom: top.custom,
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
		...findPeak(moments, heat),
		busiest: MONTHS[indexOfMax(months)],
		heat: heat.map((row) => row.map((value) => Math.round((100 * value) / busiestHeat) / 100)),
		months,
		channels: channelShares(prompts),
	};
}

/**
 * The busiest hour inside the heatmap's busiest cell, so the headline names the cell the slide lights up. When nothing
 * falls on the heatmap's hours, the busiest weekday and hour of the whole week.
 */
function findPeak(moments: LocalMoment[], heat: number[][]): { peakDay: string; peakHour: number } {
	const cells = heat.flat();
	if (Math.max(0, ...cells) === 0) {
		const busiest = indexOfMax(
			tally(
				moments.map((moment) => moment.weekday * 24 + moment.hour),
				7 * 24,
			),
		);
		return { peakDay: WEEKDAYS[Math.floor(busiest / 24)], peakHour: busiest % 24 };
	}
	const cell = indexOfMax(cells);
	const weekday = cell % 7;
	const slotStart = HEAT_FIRST_HOUR + Math.floor(cell / 7) * HEAT_SLOT_HOURS;
	const hoursInCell = moments.filter((moment) => moment.weekday === weekday).map((moment) => moment.hour - slotStart);
	return { peakDay: WEEKDAYS[weekday], peakHour: slotStart + indexOfMax(tally(hoursInCell, HEAT_SLOT_HOURS)) };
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
