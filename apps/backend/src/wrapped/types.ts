/** Everything the Wrapped deck shows, in the shape its slides read. Pairs are `[label, value]`. */
export interface WrappedDeck {
	year: number;
	firstName: string;
	messages: number;
	conversations: number;
	sqlQueries: number;
	hours: number;
	/** The member's best rank among the org's active members, over the metric they rank best on. */
	topPct: number;
	/** The member's place on that metric, ties sharing it. Absent on older frozen decks. */
	topRank?: number;
	topBy: WrappedRankMetric;
	data: [string, [string, number][]][];
	/** Usage of the leading table. Absent on older frozen decks and decks without tables. */
	tableUsage?: {
		distinctTables: number;
		chats: number;
		months: number[];
		pairedWith: [string, number] | null;
	};
	nice: {
		score: number;
		verdict: string;
		nicerThanPercent: number | null;
		word: [string, number] | null;
		chips: [string, number][];
	} | null;
	/** `id` and `custom` are absent on older frozen decks; only custom stories have a screenshot. */
	story: { id?: string; custom?: boolean; title: string; views: number; others: [string, number][] } | null;
	inv: { title: string; queries: number; messages: number; others: [string, number][] } | null;
	rhythm: {
		peakDay: string;
		peakHour: number;
		busiest: string;
		/** Rows are two-hour slots from 8h to 20h, columns Monday to Sunday, 1 is the busiest slot. */
		heat: number[][];
		months: number[];
		channels: [string, number][];
	};
	awards: WrappedAward[];
	partner: WrappedPartner | null;
	chart: WrappedPersonality;
	topTable: string;
	/** The closing card's text, written by an LLM the first time the member opens their Wrapped; a template until then. */
	summary?: WrappedSummary | null;
}

export interface WrappedSummary {
	blurb: string;
	/** Older saved recaps included a second title and a list of highlights. */
	headline?: string;
	highlights?: string[];
}

/** "What chart are you": the chart a member is, picked against every nao Cloud user and varied inside the org. */
export interface WrappedPersonality {
	/** Chart id from the catalogue, such as `scatter`. */
	id: string;
	/** The chart, such as "Scatter". */
	name: string;
	/** The persona, such as "The Detective". */
	title: string;
	zinger: string;
	why: string;
	/** Top % of nao Cloud users on the chart's ranking, null for the fallback chart. */
	topPct: number | null;
	stat: { value: string; label: string } | null;
	/** Other members of the org who got the same chart. */
	teammates: number;
}

export interface WrappedAward {
	title: string[];
	/** `{n}` is replaced by the value. */
	sub: string;
	value: number | string;
	/** Name, value, whether it is the member, rank: the member keeps their real rank even below the top three. */
	board: [string, number | string, boolean, number][];
	bg: 'trails' | 'neon';
}

export interface WrappedPartnerTrait {
	label: string;
	/** Similarity score 0..100 for this dimension. */
	score: number;
	detail: string;
}

/** The colleague closest to the member across all Wrapped metrics. */
export interface WrappedPartner {
	name: string;
	/** Overall similarity 0..100 from multi-metric distance across active dimensions. */
	similarity: number;
	tables: number;
	topTable: string | null;
	/** Top dimensions where the pair is closest. */
	traits: WrappedPartnerTrait[];
}

/** What admins see of each member's Wrapped in the settings. */
export interface WrappedMemberSummary extends Pick<
	WrappedDeck,
	'messages' | 'conversations' | 'sqlQueries' | 'hours' | 'topPct' | 'topRank' | 'topBy'
> {
	userId: string;
	name: string;
	email: string;
	/** The member's chart persona, such as "The Detective". */
	profile: string;
	chart: string;
}

export interface OrgWrappedOverview {
	/** When the org's decks were frozen, null until a member opens Wrapped or an admin generates them. */
	frozenAt: Date | null;
	/** The decks count activity up to this date, excluded. */
	windowEnd: Date | null;
	members: WrappedMemberSummary[];
}

export interface WrappedAvailability {
	enabled: boolean;
	/** Whether the member has a Wrapped: they were active in the window it counts, and it is enabled. */
	hasDeck: boolean;
	/** Whether admins may turn Wrapped on and off, which takes an Enterprise license. */
	canToggle: boolean;
}

/** Metrics a member can be ranked on, in the order a tie between ranks is broken. */
export const WRAPPED_RANK_METRICS = ['messages', 'sqlQueries', 'hours', 'conversations'] as const;
export type WrappedRankMetric = (typeof WRAPPED_RANK_METRICS)[number];

/** A member's headline numbers, counted in SQL, with their top % and rank on each metric. */
export interface WrappedMemberStats {
	userId: string;
	messages: number;
	conversations: number;
	sqlQueries: number;
	hours: number;
	topPct: Record<WrappedRankMetric, number>;
	rank: Record<WrappedRankMetric, number>;
}

/** What the SQL counts for a member in the window, outside their own prompts: it feeds their chart and awards. */
export interface MemberSignals {
	mcpCalls: number;
	stories: number;
	maxStoriesOneChat: number;
	storyVersions: number;
	storiesWithVersions: number;
	maxVersionsOneStory: number;
	sharedStories: number;
	pageViews: number;
	downloads: number;
	authorsViewed: number;
	storyViewers: number;
	automations: number;
	automationRuns: number;
	/** Page views by others on the member's stories. */
	storyViews: number;
	/** Tool calls that failed in the member's chats. */
	toolErrors: number;
	/** Answers the member rated up or down. */
	feedback: number;
}

export const EMPTY_MEMBER_SIGNALS: MemberSignals = {
	mcpCalls: 0,
	stories: 0,
	maxStoriesOneChat: 0,
	storyVersions: 0,
	storiesWithVersions: 0,
	maxVersionsOneStory: 0,
	sharedStories: 0,
	pageViews: 0,
	downloads: 0,
	authorsViewed: 0,
	storyViewers: 0,
	automations: 0,
	automationRuns: 0,
	storyViews: 0,
	toolErrors: 0,
	feedback: 0,
};
