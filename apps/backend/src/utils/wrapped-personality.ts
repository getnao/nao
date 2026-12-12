import { createHash } from 'node:crypto';

import catalogueJson from '../data/wrapped-personality-catalogue.json';
import referenceJson from '../data/wrapped-personality-reference.json';
import type { ActivityPrompt } from '../queries/wrapped.queries';
import type { MemberSignals, WrappedPersonality } from '../types/wrapped';

/**
 * "What chart are you": each member gets the chart whose ranking they place best on against every nao Cloud user,
 * from the fixed percentiles of `wrapped-personality-reference.json`, with charts varied inside the org.
 * Thresholds and texts come from `wrapped-personality-catalogue.json`, so both files can be swapped for a new release.
 */

export interface PersonalityActivity {
	userId: string;
	prompts: ActivityPrompt[];
	promptTexts: string[];
	tables: number;
	clarifications: number;
	signals: MemberSignals;
}

/** A member's features, named as in the catalogue, and the facts their headline stat can show. */
export interface PersonalityMeasure {
	userId: string;
	features: Features;
	facts: Facts;
	signals: MemberSignals;
}

type Features = Record<string, number | null>;

interface Facts {
	oneMessageChats: number;
	longestStreak: number;
	firstDay: string | null;
	longestMessageWords: number;
	latestNightTime: string | null;
	weekendDays: number;
}

interface Condition {
	feature?: string;
	op?: '>=' | '<=' | '>' | '<' | '==';
	value?: number;
	all?: Condition[];
	any?: Condition[];
}

interface CatalogueChart {
	id: string;
	chart: string;
	title: string;
	zinger: string;
	why: string;
	conditions: Condition | null;
	ranking: { feature?: string; expression?: string; tiebreak?: { feature: string } } | null;
}

interface ReferenceChart {
	chart_id: string;
	higher_is_better: boolean;
	n_eligible: number;
	breakpoints: number[];
	headline_stat: string;
}

interface Candidate {
	chartId: string;
	score: number | null;
	raceKey: number;
}

const CATALOGUE = new Map((catalogueJson.charts as CatalogueChart[]).map((chart) => [chart.id, chart]));
const REFERENCE = new Map((referenceJson.charts as ReferenceChart[]).map((chart) => [chart.chart_id, chart]));
const FALLBACK_CHART = referenceJson.fallback.chart_id;
const CANDIDATES_PER_MEMBER = 3;
const EVENING_START_HOUR = 19;
const EVENING_END_HOUR = 2;
/** The night ends at 5am: 1:30am is later than 11pm. */
const NIGHT_SHIFT_HOURS = 19;
const DAY_MS = 86_400_000;

export function measurePersonality(activity: PersonalityActivity, timeZone: string): PersonalityMeasure {
	const { prompts, signals } = activity;
	const moments = prompts.map((prompt) => localMoment(prompt.createdAt, timeZone));
	const days = [...new Set(moments.map((moment) => moment.day))].sort((a, b) => a - b);
	const weeks = new Set(moments.map((moment) => moment.day - moment.weekday)).size;
	const weekendDays = new Set(moments.filter((moment) => moment.weekday >= 5).map((moment) => moment.day)).size;
	const perChat = [...countBy(prompts.map((prompt) => prompt.chatId)).values()];
	const sources = new Set(prompts.map((prompt) => prompt.source ?? 'web'));
	const firstDay = days[0];
	const lastDay = days.at(-1);
	const messages = prompts.length;
	const chats = perChat.length;
	const lengths = activity.promptTexts.map((text) => text.length);

	const features: Features = {
		n_msgs: messages,
		n_chats: chats,
		msgs_per_chat: ratio(messages, chats),
		active_weeks: weeks,
		days_per_active_week: ratio(days.length, weeks),
		weekend_active_days: weekendDays,
		weekend_share: ratio(weekendDays, days.length),
		evening_share: ratio(moments.filter(isEvening).length, messages),
		n_channels: sources.size + (signals.mcpCalls > 0 && !sources.has('mcp') ? 1 : 0),
		n_mcp_calls: signals.mcpCalls,
		avg_msg_len: ratio(
			lengths.reduce((total, length) => total + length, 0),
			lengths.length,
		),
		tenure_days: firstDay === undefined || lastDay === undefined ? null : lastDay - firstDay,
		growth_ratio: growthRatio(moments, firstDay, lastDay),
		max_msgs_one_chat: chats ? Math.max(...perChat) : null,
		n_clarifications: activity.clarifications,
		clarif_per_msg: ratio(activity.clarifications, messages),
		n_tables: activity.tables,
		n_stories: signals.stories,
		stories_per_chat: ratio(signals.stories, chats) ?? 0,
		max_stories_one_chat: signals.maxStoriesOneChat,
		versions_per_story: ratio(signals.storyVersions, signals.storiesWithVersions),
		n_shared_stories: signals.sharedStories,
		n_page_views: signals.pageViews,
		n_downloads: signals.downloads,
		n_authors_viewed: signals.authorsViewed,
		n_automations: signals.automations,
	};
	const facts: Facts = {
		oneMessageChats: perChat.filter((count) => count === 1).length,
		longestStreak: longestStreak(days),
		firstDay: firstDay === undefined ? null : formatDay(firstDay),
		longestMessageWords: Math.max(0, ...activity.promptTexts.map(countWords)),
		latestNightTime: latestNightTime(moments),
		weekendDays,
	};
	return { userId: activity.userId, features, facts, signals };
}

/**
 * One chart per member. Members with the fewest options pick first; each takes, among their top 3, the chart least
 * used so far in the org, rare charts winning ties. Same members, data and seed give the same charts.
 */
export function assignPersonalities(members: PersonalityMeasure[], seed: string): Map<string, WrappedPersonality> {
	const drafts = members
		.map((member) => ({ member, options: candidatesOf(member.userId, member.features, seed) }))
		.sort(
			(a, b) =>
				a.options.length - b.options.length ||
				compareText(md5(a.member.userId + seed), md5(b.member.userId + seed)),
		);
	const used = new Map<string, number>();
	const picks = drafts.map(({ member, options }) => {
		const pick = [...options].sort(
			(a, b) => (used.get(a.chartId) ?? 0) - (used.get(b.chartId) ?? 0) || a.raceKey - b.raceKey,
		)[0];
		used.set(pick.chartId, (used.get(pick.chartId) ?? 0) + 1);
		return { member, pick };
	});
	return new Map(
		picks.map(({ member, pick }) => [member.userId, describe(member, pick, (used.get(pick.chartId) ?? 1) - 1)]),
	);
}

/** The member's top 3 charts by percentile against nao Cloud, or the fallback when they qualify for none. */
function candidatesOf(userId: string, features: Features, seed: string): Candidate[] {
	const scored = [...CATALOGUE.values()]
		.filter((chart) => chart.conditions && meets(chart.conditions, features))
		.flatMap((chart) => {
			const reference = REFERENCE.get(chart.id);
			const value = rankingValue(chart, features);
			return reference && value !== null ? [{ chart, reference, score: scoreOf(value, reference) }] : [];
		})
		.sort((a, b) => b.score - a.score || compareText(a.chart.id, b.chart.id))
		.slice(0, CANDIDATES_PER_MEMBER);
	if (!scored.length) {
		return [{ chartId: FALLBACK_CHART, score: null, raceKey: raceKey(userId, FALLBACK_CHART, seed, 0) }];
	}
	return scored.map(({ chart, reference, score }) => ({
		chartId: chart.id,
		score,
		raceKey: raceKey(userId, chart.id, seed, reference.n_eligible),
	}));
}

function meets(condition: Condition, features: Features): boolean {
	if (condition.all) {
		return condition.all.every((part) => meets(part, features));
	}
	if (condition.any) {
		return condition.any.some((part) => meets(part, features));
	}
	const value = condition.feature ? features[condition.feature] : null;
	if (value === null || value === undefined || condition.value === undefined) {
		return false;
	}
	switch (condition.op) {
		case '>=':
			return value >= condition.value;
		case '<=':
			return value <= condition.value;
		case '>':
			return value > condition.value;
		case '<':
			return value < condition.value;
		default:
			return value === condition.value;
	}
}

/** The value a chart ranks on; a tiebreak feature only orders members equal on the main one. */
function rankingValue(chart: CatalogueChart, features: Features): number | null {
	const ranking = chart.ranking;
	if (ranking?.expression) {
		return ranking.expression.split('+').reduce((total, term) => total + (features[term.trim()] ?? 0), 0);
	}
	const value = ranking?.feature ? features[ranking.feature] : null;
	if (value === null || value === undefined) {
		return null;
	}
	const tiebreak = ranking?.tiebreak ? (features[ranking.tiebreak.feature] ?? 0) : 0;
	return value + Math.min(tiebreak, 9999) / 10000;
}

/** Percentile among nao Cloud users from the reference breakpoints, flipped when lower is better. */
function scoreOf(value: number, reference: ReferenceChart): number {
	const below = reference.breakpoints.filter((breakpoint) => breakpoint < value).length;
	const equal = reference.breakpoints.filter((breakpoint) => breakpoint === value).length;
	const percentile = (below + 0.5 * equal) / reference.breakpoints.length;
	return reference.higher_is_better ? percentile : 1 - percentile;
}

/** A deterministic weighted draw: the lowest key wins, and rare charts get lower keys more often. */
function raceKey(userId: string, chartId: string, seed: string, eligible: number): number {
	const draw = parseInt(md5(`${userId}:${chartId}:${seed}`).slice(0, 8), 16);
	return -Math.log((draw + 1) / 4294967297) * Math.sqrt(1 + eligible);
}

function describe(measure: PersonalityMeasure, pick: Candidate, teammates: number): WrappedPersonality {
	const chart = CATALOGUE.get(pick.chartId);
	return {
		id: pick.chartId,
		name: chart?.chart ?? 'Bar',
		title: chart?.title ?? 'The Basic',
		zinger: chart?.zinger ?? '',
		why: chart?.why ?? '',
		topPct: pick.score === null ? null : Math.max(1, Math.round((1 - pick.score) * 100)),
		stat: nonZero(headlineStat(pick.chartId, measure)),
		teammates,
	};
}

/** The member's biggest number for their chart, labelled as in the reference. */
function headlineStat(chartId: string, { features, facts, signals }: PersonalityMeasure): WrappedPersonality['stat'] {
	const label = REFERENCE.get(chartId)?.headline_stat ?? '';
	const count = (value: number | null) => String(value ?? 0);
	switch (chartId) {
		case 'kpi_card':
			return { value: count(facts.oneMessageChats), label };
		case 'line':
			return { value: count(facts.longestStreak), label };
		case 'stacked_bar':
			return { value: count(signals.stories), label };
		case 'scatter':
			return { value: count(features.n_tables), label };
		case 'mixed':
			return signals.mcpCalls > 0
				? { value: count(signals.mcpCalls), label }
				: { value: count(features.n_channels), label: 'places you asked nao' };
		case 'donut':
			return { value: count(signals.storyViewers), label };
		case 'horizontal_bar':
			return { value: (features.msgs_per_chat ?? 0).toFixed(1), label };
		case 'area':
			return { value: `×${(features.growth_ratio ?? 0).toFixed(1)}`, label };
		case 'box_plot':
			return { value: count(features.n_clarifications), label };
		case 'word_cloud':
			return { value: count(facts.longestMessageWords), label };
		case 'heatmap':
			return facts.latestNightTime ? { value: facts.latestNightTime, label } : null;
		case 'radar':
			if (signals.automationRuns > 0) {
				return { value: count(signals.automationRuns), label: 'automation runs' };
			}
			return facts.weekendDays > 0
				? { value: count(facts.weekendDays), label: 'weekend days on nao' }
				: { value: count(signals.automations), label: 'automations set up' };
		case 'table':
			return { value: count(signals.downloads), label };
		case 'pie':
			return { value: count(signals.pageViews), label };
		case 'sankey':
			return { value: count(features.max_msgs_one_chat), label };
		case 'map':
			return { value: count(signals.authorsViewed), label };
		case 'waterfall':
			return { value: count(signals.maxVersionsOneStory), label };
		default:
			return facts.firstDay ? { value: facts.firstDay, label: 'first question this year' } : null;
	}
}

/** A zero says nothing worth celebrating: the slide shows the zinger alone instead. */
function nonZero(stat: WrappedPersonality['stat']): WrappedPersonality['stat'] {
	return stat && stat.value !== '0' ? stat : null;
}

function growthRatio(moments: LocalMoment[], firstDay?: number, lastDay?: number): number | null {
	if (firstDay === undefined || lastDay === undefined) {
		return null;
	}
	const first30 = moments.filter((moment) => moment.day < firstDay + 30).length;
	const last30 = moments.filter((moment) => moment.day >= lastDay - 30).length;
	return last30 / Math.max(first30, 3);
}

function longestStreak(days: number[]): number {
	let longest = 0;
	let current = 0;
	days.forEach((day, index) => {
		current = index > 0 && day === days[index - 1] + 1 ? current + 1 : 1;
		longest = Math.max(longest, current);
	});
	return longest;
}

function latestNightTime(moments: LocalMoment[]): string | null {
	const nightMinute = (moment: LocalMoment) => ((moment.hour + NIGHT_SHIFT_HOURS) % 24) * 60 + moment.minute;
	const latest = moments.reduce<LocalMoment | null>(
		(best, moment) => (!best || nightMinute(moment) > nightMinute(best) ? moment : best),
		null,
	);
	return latest ? `${pad(latest.hour)}:${pad(latest.minute)}` : null;
}

function isEvening(moment: LocalMoment): boolean {
	return moment.hour >= EVENING_START_HOUR || moment.hour < EVENING_END_HOUR;
}

interface LocalMoment {
	/** Days since 1970-01-01 in the time zone, so consecutive days differ by one. */
	day: number;
	/** Monday is 0. */
	weekday: number;
	hour: number;
	minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function localMoment(date: Date, timeZone: string): LocalMoment {
	let formatter = formatters.get(timeZone);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat('en-US', {
			timeZone,
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			hourCycle: 'h23',
		});
		formatters.set(timeZone, formatter);
	}
	const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, Number(part.value)]));
	const day = Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS;
	return { day, weekday: (new Date(day * DAY_MS).getUTCDay() + 6) % 7, hour: parts.hour % 24, minute: parts.minute };
}

function formatDay(day: number): string {
	return new Date(day * DAY_MS).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
}

function countWords(text: string): number {
	return text.split(/\s+/).filter(Boolean).length;
}

function ratio(numerator: number, denominator: number): number | null {
	return denominator ? numerator / denominator : null;
}

function countBy(values: string[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const value of values) {
		counts.set(value, (counts.get(value) ?? 0) + 1);
	}
	return counts;
}

function md5(text: string): string {
	return createHash('md5').update(text).digest('hex');
}

function compareText(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function pad(value: number): string {
	return String(value).padStart(2, '0');
}
