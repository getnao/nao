import type { MessageSource } from '../types/chat';
import type { PersonalityMeasure } from './personality';
import { type PolitenessBreakdown, politenessVerdict } from './scoring';
import type { WrappedMemberStats, WrappedPartner, WrappedPartnerTrait } from './types';
import type { ActivityPrompt } from './wrapped.queries';

/**
 * Matches each active member with their closest colleague using a symmetric weighted Gower distance across six
 * behavioral pillars: shared tables, weekly/hourly rhythm, usage volume, prompting style, politeness tone, and
 * channels/workflow features. Dimensions that are empty for a pair or constant across the org are skipped and the
 * remaining weights renormalized, while natural domain floors prevent tiny orgs from inflating small differences.
 */

export interface PartnerMember {
	userId: string;
	stats: WrappedMemberStats;
	measure: PersonalityMeasure;
	prompts: ActivityPrompt[];
	tables: [string, number][];
	politeness: PolitenessBreakdown;
}

export interface PartnerOptions {
	timeZone: string;
	monthCount: number;
	userNames: Map<string, string>;
}

type DimensionId = 'data' | 'rhythm' | 'volume' | 'style' | 'tone' | 'workflow';

type ScalarKey =
	| 'logMessages'
	| 'logConversations'
	| 'logSqlQueries'
	| 'logHours'
	| 'logActiveWeeks'
	| 'daysPerActiveWeek'
	| 'logMsgsPerChat'
	| 'logAvgMsgLen'
	| 'logSqlPerMsg'
	| 'logTableCount'
	| 'clarifPerMsg'
	| 'logMaxMsgsOneChat'
	| 'eveningShare'
	| 'weekendShare'
	| 'politenessScore'
	| 'logStories'
	| 'logAutomations'
	| 'logMcp'
	| 'logConsumption'
	| 'logFeedback';

interface MemberProfile {
	userId: string;
	messages: number;
	hours: number;
	promptsCount: number;
	tableCounts: Map<string, number>;
	tableWeights: Map<string, number>;
	hourDist: number[];
	weekdayDist: number[];
	monthDist: number[];
	peakDay: string;
	peakHour: number;
	busiestMonth: string;
	channelDist: Map<string, number>;
	topChannel: [string, number] | null;
	scalars: Record<ScalarKey, number | null>;
	hasToneSignal: boolean;
	msgsPerChat: number;
	avgMsgLen: number | null;
	sqlPerMsg: number;
	eveningShare: number;
	stories: number;
	automations: number;
	mcpCalls: number;
}

interface OrgCalibration {
	scales: Record<ScalarKey, number>;
	hasClarifications: boolean;
	hasMultipleChannels: boolean;
	activeWorkflowKeys: ScalarKey[];
}

interface DimensionDistance {
	id: DimensionId;
	distance: number;
	informative: boolean;
}

interface PairComparison {
	distance: number;
	similarity: number;
	sharedTables: number;
	topTable: string | null;
	dimensions: DimensionDistance[];
}

interface BestMatch {
	partnerIndex: number;
	comparison: PairComparison;
}

const DIMENSION_WEIGHTS: Record<DimensionId, number> = {
	data: 0.25,
	rhythm: 0.22,
	volume: 0.18,
	style: 0.15,
	tone: 0.1,
	workflow: 0.1,
};

const DIMENSION_LABELS: Record<DimensionId, string> = {
	data: 'Shared data',
	rhythm: 'Rhythm',
	volume: 'Activity',
	style: 'Chat style',
	tone: 'Tone',
	workflow: 'Workflow',
};

const DIMENSION_PRIORITY: Record<DimensionId, number> = {
	data: 0,
	rhythm: 1,
	style: 2,
	workflow: 3,
	tone: 4,
	volume: 5,
};

const VOLUME_KEYS: ScalarKey[] = [
	'logMessages',
	'logConversations',
	'logSqlQueries',
	'logHours',
	'logActiveWeeks',
	'daysPerActiveWeek',
];

const BASE_STYLE_KEYS: ScalarKey[] = [
	'logMsgsPerChat',
	'logAvgMsgLen',
	'logSqlPerMsg',
	'logTableCount',
	'logMaxMsgsOneChat',
];

const WORKFLOW_KEYS: ScalarKey[] = ['logStories', 'logAutomations', 'logMcp', 'logConsumption', 'logFeedback'];

const NATURAL_FLOORS: Record<ScalarKey, number> = {
	logMessages: 3.5,
	logConversations: 3.0,
	logSqlQueries: 4.0,
	logHours: 2.5,
	logActiveWeeks: 2.0,
	daysPerActiveWeek: 4.0,
	logMsgsPerChat: 1.8,
	logAvgMsgLen: 2.2,
	logSqlPerMsg: 1.4,
	logTableCount: 2.5,
	clarifPerMsg: 0.35,
	logMaxMsgsOneChat: 2.5,
	eveningShare: 0.5,
	weekendShare: 0.5,
	politenessScore: 35,
	logStories: 2.0,
	logAutomations: 2.5,
	logMcp: 2.5,
	logConsumption: 2.5,
	logFeedback: 2.0,
};

const ALL_SCALAR_KEYS = Object.keys(NATURAL_FLOORS) as ScalarKey[];

/** Circular Gaussian kernel (sigma = 1.5h) so adjacent work hours stay close in distance. */
const HOUR_KERNEL: [number, number][] = [-3, -2, -1, 0, 1, 2, 3].map((offset) => [
	offset,
	Math.exp(-0.5 * (offset / 1.5) ** 2),
]);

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

const TIE_TOLERANCE = 1e-9;
const MAX_TRAITS = 3;

export function pickPartners(members: PartnerMember[], options: PartnerOptions): Map<string, WrappedPartner | null> {
	const results = new Map<string, WrappedPartner | null>(members.map((member) => [member.userId, null]));
	const active = members.filter((member) => member.prompts.length > 0);
	if (active.length < 2) {
		return results;
	}

	const profiles = active.map((member) => buildProfile(member, options.timeZone, options.monthCount));
	const calibration = calibrateOrg(profiles);
	const bestByIndex: (BestMatch | null)[] = Array.from({ length: profiles.length }, () => null);

	for (let i = 0; i < profiles.length; i++) {
		for (let j = i + 1; j < profiles.length; j++) {
			const comparison = comparePair(profiles[i], profiles[j], calibration, options.monthCount);
			if (isBetterMatch(bestByIndex[i], comparison, profiles[j], profiles)) {
				bestByIndex[i] = { partnerIndex: j, comparison };
			}
			if (isBetterMatch(bestByIndex[j], comparison, profiles[i], profiles)) {
				bestByIndex[j] = { partnerIndex: i, comparison };
			}
		}
	}

	for (let i = 0; i < profiles.length; i++) {
		const best = bestByIndex[i];
		if (!best) {
			continue;
		}
		const partner = profiles[best.partnerIndex];
		const traits = buildTraits(profiles[i], partner, best.comparison, calibration, options.monthCount);
		results.set(profiles[i].userId, {
			name: firstName(options.userNames.get(partner.userId)),
			similarity: best.comparison.similarity,
			tables: best.comparison.sharedTables,
			topTable: best.comparison.topTable,
			traits,
		});
	}

	return results;
}

function buildProfile(member: PartnerMember, timeZone: string, monthCount: number): MemberProfile {
	const { stats, measure, prompts, tables, politeness } = member;
	const { features, signals } = measure;
	const moments = prompts.map((prompt) => localMoment(prompt.createdAt, timeZone));

	const rawHours = tally(
		moments.map((moment) => moment.hour),
		24,
	);
	const rawWeekdays = tally(
		moments.map((moment) => moment.weekday),
		7,
	);
	const clampedMonths = Math.max(1, Math.min(12, monthCount));
	const rawMonths = tally(
		moments.map((moment) => moment.month),
		12,
	).slice(0, clampedMonths);

	const tableCounts = new Map(tables.filter(([, count]) => count > 0));
	const tableWeights = normalizeLogWeights(tableCounts);
	const channelCounts = countBy(prompts.map((prompt) => CHANNEL_NAMES[prompt.source ?? 'web'] ?? 'UI'));
	const channelDist = normalizeCounts(channelCounts);
	const topChannel = topMapEntry(channelDist);
	const sqlPerMsg = stats.messages > 0 ? stats.sqlQueries / stats.messages : 0;
	const automations = signals.automations + signals.automationRuns;

	return {
		userId: member.userId,
		messages: stats.messages,
		hours: stats.hours,
		promptsCount: prompts.length,
		tableCounts,
		tableWeights,
		hourDist: smoothCircularHours(rawHours),
		weekdayDist: normalizeArray(rawWeekdays),
		monthDist: normalizeArray(rawMonths),
		peakDay: WEEKDAYS[indexOfMax(rawWeekdays)],
		peakHour: indexOfMax(rawHours),
		busiestMonth: MONTHS[indexOfMax(rawMonths)],
		channelDist,
		topChannel,
		scalars: {
			logMessages: Math.log1p(stats.messages),
			logConversations: Math.log1p(stats.conversations),
			logSqlQueries: Math.log1p(stats.sqlQueries),
			logHours: Math.log1p(stats.hours),
			logActiveWeeks: Math.log1p(features.active_weeks ?? 0),
			daysPerActiveWeek: features.days_per_active_week ?? 0,
			logMsgsPerChat: Math.log1p(features.msgs_per_chat ?? 0),
			logAvgMsgLen: features.avg_msg_len === null ? null : Math.log1p(features.avg_msg_len),
			logSqlPerMsg: Math.log1p(sqlPerMsg),
			logTableCount: Math.log1p(features.n_tables ?? 0),
			clarifPerMsg: features.clarif_per_msg ?? 0,
			logMaxMsgsOneChat: Math.log1p(features.max_msgs_one_chat ?? 0),
			eveningShare: features.evening_share ?? 0,
			weekendShare: features.weekend_share ?? 0,
			politenessScore: politeness.prompts > 0 ? politeness.score : null,
			logStories: Math.log1p(signals.stories),
			logAutomations: Math.log1p(automations),
			logMcp: Math.log1p(signals.mcpCalls),
			logConsumption: Math.log1p(signals.pageViews + signals.downloads),
			logFeedback: Math.log1p(signals.feedback),
		},
		hasToneSignal: politeness.nicePrompts > 0 || politeness.meanPrompts > 0 || politeness.insultPrompts > 0,
		msgsPerChat: features.msgs_per_chat ?? 0,
		avgMsgLen: features.avg_msg_len,
		sqlPerMsg,
		eveningShare: features.evening_share ?? 0,
		stories: signals.stories,
		automations,
		mcpCalls: signals.mcpCalls,
	};
}

function calibrateOrg(profiles: MemberProfile[]): OrgCalibration {
	const scales = {} as Record<ScalarKey, number>;
	const maxes = {} as Record<ScalarKey, number>;

	for (const key of ALL_SCALAR_KEYS) {
		let min = Number.POSITIVE_INFINITY;
		let max = Number.NEGATIVE_INFINITY;
		for (const profile of profiles) {
			const value = profile.scalars[key];
			if (value === null) {
				continue;
			}
			if (value < min) {
				min = value;
			}
			if (value > max) {
				max = value;
			}
		}
		const span = min <= max ? max - min : 0;
		scales[key] = Math.max(NATURAL_FLOORS[key], span);
		maxes[key] = max > Number.NEGATIVE_INFINITY ? max : 0;
	}

	const distinctChannels = new Set<string>();
	for (const profile of profiles) {
		for (const channel of profile.channelDist.keys()) {
			distinctChannels.add(channel);
		}
	}

	return {
		scales,
		hasClarifications: maxes.clarifPerMsg > 0,
		hasMultipleChannels: distinctChannels.size > 1,
		activeWorkflowKeys: WORKFLOW_KEYS.filter((key) => maxes[key] > 0),
	};
}

function comparePair(a: MemberProfile, b: MemberProfile, cal: OrgCalibration, monthCount: number): PairComparison {
	const dimensions: DimensionDistance[] = [];
	const { sharedTables, topTable } = sharedTableSummary(a.tableCounts, b.tableCounts);

	if (a.tableWeights.size > 0 || b.tableWeights.size > 0) {
		const overlap = mapOverlap(a.tableWeights, b.tableWeights);
		dimensions.push({ id: 'data', distance: 1 - overlap, informative: sharedTables > 0 });
	}

	dimensions.push({
		id: 'rhythm',
		distance: rhythmDistance(a, b, cal, monthCount),
		informative: true,
	});

	dimensions.push({
		id: 'volume',
		distance: rmsScalarDistance(a, b, VOLUME_KEYS, cal),
		informative: true,
	});

	const styleKeys = cal.hasClarifications ? [...BASE_STYLE_KEYS, 'clarifPerMsg' as const] : BASE_STYLE_KEYS;
	dimensions.push({
		id: 'style',
		distance: rmsScalarDistance(a, b, styleKeys, cal),
		informative: true,
	});

	const hasToneSignal = a.hasToneSignal || b.hasToneSignal;
	if (hasToneSignal && a.scalars.politenessScore !== null && b.scalars.politenessScore !== null) {
		dimensions.push({
			id: 'tone',
			distance: scalarDistance(a, b, 'politenessScore', cal) ?? 0,
			informative: true,
		});
	}

	const workflowDist = workflowDistance(a, b, cal);
	if (workflowDist !== null) {
		dimensions.push({ id: 'workflow', distance: workflowDist, informative: true });
	}

	let weightedSum = 0;
	let totalWeight = 0;
	for (const dim of dimensions) {
		const weight = DIMENSION_WEIGHTS[dim.id];
		weightedSum += weight * dim.distance;
		totalWeight += weight;
	}
	const distance = totalWeight > 0 ? clamp01(weightedSum / totalWeight) : 1;
	return {
		distance,
		similarity: Math.round((1 - distance) * 100),
		sharedTables,
		topTable,
		dimensions,
	};
}

function rhythmDistance(a: MemberProfile, b: MemberProfile, cal: OrgCalibration, monthCount: number): number {
	const parts: [number, number][] = [
		[0.45, l1Distance(a.hourDist, b.hourDist)],
		[0.25, l1Distance(a.weekdayDist, b.weekdayDist)],
		[0.075, scalarDistance(a, b, 'eveningShare', cal) ?? 0],
		[0.075, scalarDistance(a, b, 'weekendShare', cal) ?? 0],
	];
	if (monthCount > 1 && hasPositive(a.monthDist) && hasPositive(b.monthDist)) {
		parts.push([0.15, l1Distance(a.monthDist, b.monthDist)]);
	}
	const weightSum = parts.reduce((sum, [weight]) => sum + weight, 0);
	const total = parts.reduce((sum, [weight, dist]) => sum + weight * dist, 0);
	return clamp01(total / weightSum);
}

function workflowDistance(a: MemberProfile, b: MemberProfile, cal: OrgCalibration): number | null {
	const parts: number[] = [];
	if (cal.hasMultipleChannels && a.channelDist.size > 0 && b.channelDist.size > 0) {
		parts.push(1 - mapOverlap(a.channelDist, b.channelDist));
	}
	if (cal.activeWorkflowKeys.length > 0) {
		parts.push(rmsScalarDistance(a, b, cal.activeWorkflowKeys, cal));
	}
	if (parts.length === 0) {
		return null;
	}
	return clamp01(parts.reduce((sum, value) => sum + value, 0) / parts.length);
}

function rmsScalarDistance(a: MemberProfile, b: MemberProfile, keys: ScalarKey[], cal: OrgCalibration): number {
	let sumSquares = 0;
	let count = 0;
	for (const key of keys) {
		const dist = scalarDistance(a, b, key, cal);
		if (dist !== null) {
			sumSquares += dist * dist;
			count++;
		}
	}
	return count > 0 ? clamp01(Math.sqrt(sumSquares / count)) : 0;
}

function scalarDistance(a: MemberProfile, b: MemberProfile, key: ScalarKey, cal: OrgCalibration): number | null {
	const va = a.scalars[key];
	const vb = b.scalars[key];
	if (va === null || vb === null) {
		return null;
	}
	return clamp01(Math.abs(va - vb) / cal.scales[key]);
}

function isBetterMatch(
	current: BestMatch | null,
	candidate: PairComparison,
	candidateProfile: MemberProfile,
	profiles: MemberProfile[],
): boolean {
	if (!current) {
		return true;
	}
	const diff = candidate.distance - current.comparison.distance;
	if (Math.abs(diff) > TIE_TOLERANCE) {
		return diff < 0;
	}
	if (candidate.sharedTables !== current.comparison.sharedTables) {
		return candidate.sharedTables > current.comparison.sharedTables;
	}
	const currentProfile = profiles[current.partnerIndex];
	if (candidateProfile.messages !== currentProfile.messages) {
		return candidateProfile.messages > currentProfile.messages;
	}
	return candidateProfile.userId < currentProfile.userId;
}

function buildTraits(
	me: MemberProfile,
	partner: MemberProfile,
	comparison: PairComparison,
	cal: OrgCalibration,
	monthCount: number,
): WrappedPartnerTrait[] {
	return comparison.dimensions
		.map((dim) => ({ dim, score: Math.round((1 - dim.distance) * 100) }))
		.filter(({ score }) => score > 0)
		.sort(
			(a, b) =>
				Number(b.dim.informative) - Number(a.dim.informative) ||
				b.score - a.score ||
				DIMENSION_PRIORITY[a.dim.id] - DIMENSION_PRIORITY[b.dim.id],
		)
		.slice(0, MAX_TRAITS)
		.map(({ dim, score }) => ({
			label: DIMENSION_LABELS[dim.id],
			score,
			detail: traitDetail(dim.id, me, partner, comparison, cal, monthCount),
		}));
}

function traitDetail(
	id: DimensionId,
	me: MemberProfile,
	partner: MemberProfile,
	comparison: PairComparison,
	cal: OrgCalibration,
	monthCount: number,
): string {
	switch (id) {
		case 'data':
			if (comparison.sharedTables === 1 && comparison.topTable) {
				return `Both queried ${comparison.topTable}`;
			}
			if (comparison.sharedTables > 1 && comparison.topTable) {
				return `${comparison.sharedTables} tables, led by ${comparison.topTable}`;
			}
			return 'Different tables explored';
		case 'rhythm': {
			const { gap, midHour } = circularHours(me.peakHour, partner.peakHour);
			if (me.peakDay === partner.peakDay && gap <= 2) {
				return `Both peak ${me.peakDay}s around ${pad(midHour)}:00`;
			}
			if (gap <= 2) {
				return `Both peak around ${pad(midHour)}:00`;
			}
			if (me.peakDay === partner.peakDay) {
				return `Both busiest on ${me.peakDay}s`;
			}
			if (monthCount > 1 && me.busiestMonth === partner.busiestMonth) {
				return `Both peaked in ${me.busiestMonth}`;
			}
			if (me.eveningShare >= 0.25 && partner.eveningShare >= 0.25) {
				return 'Both ask late in the day';
			}
			return 'Similar weekly schedule';
		}
		case 'volume':
			if (me.hours >= 2 && partner.hours >= 2 && ratioWithin(me.hours, partner.hours, 1.5)) {
				return `Both around ${Math.round((me.hours + partner.hours) / 2)}h active`;
			}
			if (me.messages >= 1 && partner.messages >= 1 && ratioWithin(me.messages, partner.messages, 1.5)) {
				const avg = Math.round((me.messages + partner.messages) / 2);
				return `Both around ${formatCount(avg)} ${avg === 1 ? 'message' : 'messages'}`;
			}
			return 'Similar activity pace';
		case 'style':
			if (
				me.msgsPerChat >= 4 &&
				partner.msgsPerChat >= 4 &&
				ratioWithin(me.msgsPerChat, partner.msgsPerChat, 1.6)
			) {
				return `Deep threads (~${((me.msgsPerChat + partner.msgsPerChat) / 2).toFixed(1)} msgs/chat)`;
			}
			if (me.msgsPerChat > 0 && me.msgsPerChat <= 2.2 && partner.msgsPerChat > 0 && partner.msgsPerChat <= 2.2) {
				return 'Both keep chats short and focused';
			}
			if (me.sqlPerMsg >= 1 && partner.sqlPerMsg >= 1) {
				return 'Both run heavy SQL per chat';
			}
			if (
				me.avgMsgLen !== null &&
				partner.avgMsgLen !== null &&
				me.avgMsgLen >= 120 &&
				partner.avgMsgLen >= 120
			) {
				return 'Both write detailed prompts';
			}
			if (me.avgMsgLen !== null && partner.avgMsgLen !== null && me.avgMsgLen <= 60 && partner.avgMsgLen <= 60) {
				return 'Both write concise prompts';
			}
			return 'Similar way of asking';
		case 'tone': {
			const myScore = Math.round(me.scalars.politenessScore ?? 60);
			const partnerScore = Math.round(partner.scalars.politenessScore ?? 60);
			const myVerdict = politenessVerdict(myScore);
			if (myVerdict === politenessVerdict(partnerScore)) {
				return `Both ${myVerdict.toLowerCase()}`;
			}
			return `You: ${myVerdict.toLowerCase()} (${myScore}/100)`;
		}
		case 'workflow':
			if (
				cal.hasMultipleChannels &&
				me.topChannel &&
				partner.topChannel &&
				me.topChannel[0] === partner.topChannel[0] &&
				me.topChannel[1] >= 0.4 &&
				partner.topChannel[1] >= 0.4
			) {
				return `Both mostly on ${me.topChannel[0]}`;
			}
			if (me.stories > 0 && partner.stories > 0) {
				return 'Both create stories';
			}
			if (me.automations > 0 && partner.automations > 0) {
				return 'Both use automations';
			}
			if (me.mcpCalls > 0 && partner.mcpCalls > 0) {
				return 'Both connect via MCP';
			}
			return 'Similar tools & channels';
	}
}

function sharedTableSummary(
	countsA: Map<string, number>,
	countsB: Map<string, number>,
): { sharedTables: number; topTable: string | null } {
	let sharedTables = 0;
	let topTable: string | null = null;
	let topMutual = 0;
	let topCombined = 0;

	for (const [table, countA] of countsA) {
		const countB = countsB.get(table);
		if (countB === undefined) {
			continue;
		}
		sharedTables++;
		const mutual = Math.min(countA, countB);
		const combined = countA + countB;
		if (
			topTable === null ||
			mutual > topMutual ||
			(mutual === topMutual && combined > topCombined) ||
			(mutual === topMutual && combined === topCombined && table < topTable)
		) {
			topTable = table;
			topMutual = mutual;
			topCombined = combined;
		}
	}

	return { sharedTables, topTable };
}

function mapOverlap(a: Map<string, number>, b: Map<string, number>): number {
	if (a.size === 0 || b.size === 0) {
		return 0;
	}
	const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
	let overlap = 0;
	for (const [key, value] of smaller) {
		const other = larger.get(key);
		if (other !== undefined) {
			overlap += Math.min(value, other);
		}
	}
	return clamp01(overlap);
}

function l1Distance(a: number[], b: number[]): number {
	let total = 0;
	for (let i = 0; i < a.length; i++) {
		total += Math.abs(a[i] - (b[i] ?? 0));
	}
	return clamp01(0.5 * total);
}

function smoothCircularHours(rawHours: number[]): number[] {
	const smoothed = Array<number>(24).fill(0);
	for (let hour = 0; hour < 24; hour++) {
		const count = rawHours[hour];
		if (count === 0) {
			continue;
		}
		for (const [offset, weight] of HOUR_KERNEL) {
			smoothed[(hour + offset + 24) % 24] += count * weight;
		}
	}
	return normalizeArray(smoothed);
}

function circularHours(h1: number, h2: number): { gap: number; midHour: number } {
	let delta = (((h2 - h1) % 24) + 24) % 24;
	if (delta > 12) {
		delta -= 24;
	}
	const gap = Math.abs(delta);
	const step = gap === 1 ? (delta > 0 ? 0 : -1) : Math.round(delta / 2);
	return { gap, midHour: (((h1 + step) % 24) + 24) % 24 };
}

function normalizeLogWeights(counts: Map<string, number>): Map<string, number> {
	let total = 0;
	const weighted = new Map<string, number>();
	for (const [key, count] of counts) {
		const weight = Math.log1p(count);
		weighted.set(key, weight);
		total += weight;
	}
	if (total === 0) {
		return new Map();
	}
	for (const [key, weight] of weighted) {
		weighted.set(key, weight / total);
	}
	return weighted;
}

function normalizeCounts(counts: Map<string, number>): Map<string, number> {
	let total = 0;
	for (const count of counts.values()) {
		total += count;
	}
	if (total === 0) {
		return new Map();
	}
	return new Map([...counts].map(([key, count]) => [key, count / total]));
}

function normalizeArray(values: number[]): number[] {
	const total = values.reduce((sum, value) => sum + value, 0);
	return total > 0 ? values.map((value) => value / total) : values.map(() => 0);
}

function hasPositive(values: number[]): boolean {
	return values.some((value) => value > 0);
}

function topMapEntry(values: Map<string, number>): [string, number] | null {
	let best: [string, number] | null = null;
	for (const entry of values) {
		if (!best || entry[1] > best[1]) {
			best = entry;
		}
	}
	return best;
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

function ratioWithin(a: number, b: number, maxRatio: number): boolean {
	const min = Math.min(a, b);
	return min > 0 && Math.max(a, b) / min <= maxRatio;
}

function formatCount(value: number): string {
	return value >= 1000
		? new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
		: String(value);
}

function pad(value: number): string {
	return String(value).padStart(2, '0');
}

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

/** Colleagues appear by first name only, as on the award boards. */
function firstName(name: string | undefined): string {
	return name?.trim().split(/\s+/)[0] || 'A colleague';
}
