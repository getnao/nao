import stopwordList from './data/stopwords.json';
import { type LanguageLexicon, POLITENESS_LEXICON } from './lexicon';

export const MIN_PROMPTS_FOR_RANK = 10;

const NEUTRAL_SCORE = 60;
/** Added to the nice and mean prompts in the ratio, so a user with only a few of them stays near the neutral score. */
const SCORE_SMOOTHING_PROMPTS = 5;
const MIN_WORDS_AFTER_GREETING = 2;
/**
 * Longer prompts are mostly pasted specs and documents, where "useless" or "not working" describe the data, not the agent.
 * ponytail: a length cut-off, not paste detection, so a long typed rant scores neutral. Upgrade by scoring only the typed
 * lines around a pasted block.
 */
const MAX_NEGATIVE_PROMPT_LENGTH = 1000;
const POLITE_KINDS = ['courtesy', 'gratitude', 'greeting', 'praise', 'apology', 'warmth'] as const;
const CATEGORY_WEIGHTS: Record<Category, number> = {
	courtesy: 1,
	gratitude: 1,
	greeting: 1,
	praise: 1,
	apology: 1,
	warmth: 1,
	frustration: -1,
	insult: -2,
};
const HEBREW_PREFIXES = [...'והבלשמכ'];
const ELISION = /^(?:l|d|j|m|n|s|t|c|qu|jusqu|lorsqu|puisqu|dell|dall|nell|sull|all|un|quest|quell)'/;
const REMOVED_FROM_PROMPT = /```[\s\S]*?(?:```|$)|`[^`\n]{0,500}`|https?:\/\/\S+|[@#/❝]\[[^\]\n]{0,500}\]/g;
/** Tone and words show in the first lines: a long paste is cut so cleaning it stays fast. */
const MAX_PROMPT_CHARS = 4000;
const PRAISE_OPENERS = 'top|super|nice|great|good|cool|tr[eè]s bien|trop fort|sympa|tr[eè]s clair|[cç]a marche|ya+y+';
/**
 * `top`, `super` or `nice` are praise only when they open the prompt as a reaction to the last answer: `top, add
 * the chart` is praise, `top 5 customers` is not.
 * ponytail: a bare opener needs punctuation or `et`/`mais` after it, so `top add the chart` scores neutral.
 */
const PRAISE_OPENER = new RegExp(
	`^(?:(?:ok|okay|ah|oui|yes|yeah)[\\s,]+(?:${PRAISE_OPENERS})\\b(?!\\s*\\d)|(?:${PRAISE_OPENERS})(?=\\s*(?:$|[!,.:;\\n–—-])|\\s+(?:et|mais)\\b))`,
	'iu',
);
const MACHINE_PROMPT_PREFIXES = ['[internal:', '[Automation run]', "I'm seeing errors loading story filter options:"];
const SLACK_THREAD_PREFIX = '[Previous messages in this Slack thread]';
const SLACK_OWN_MESSAGE_MARKER = '[Your message]\n';
const SLACK_EMOJI_CODE = /:([a-z][a-z0-9_+-]*|[+-]1):/g;
const SLACK_EMOJIS: Record<string, string> = {
	pray: '🙏',
	blush: '😊',
	slightly_smiling_face: '🙂',
	heart: '❤',
	'+1': '👍',
	thumbsup: '👍',
	clap: '👏',
	tada: '🎉',
	heart_eyes: '😍',
	smiling_face_with_3_hearts: '🥰',
	rage: '😡',
	face_with_symbols_on_mouth: '🤬',
	triumph: '😤',
	face_with_rolling_eyes: '🙄',
	hankey: '💩',
	poop: '💩',
	'-1': '👎',
	thumbsdown: '👎',
	facepalm: '🤦',
};
const SIGNALS: Signal[] = [
	{
		name: 'positive emoji',
		category: 'warmth',
		matches: (text) => /🙏|😊|🙂|❤|👍|👏|🎉|😍|🥰|:-?\)|:D\b/u.test(text),
	},
	{ name: 'praise opener', category: 'praise', matches: (text) => PRAISE_OPENER.test(text) },
	{ name: 'negative emoji', category: 'frustration', matches: (text) => /😡|🤬|😤|🙄|💩|👎|🤦/u.test(text) },
	{ name: 'shouting', category: 'frustration', matches: isShouting },
	{ name: 'repeated question marks', category: 'frustration', matches: (text) => /\?\?|\?!|!\?|？？/.test(text) },
];

export type PoliteKind = (typeof POLITE_KINDS)[number];
type Category = PoliteKind | 'frustration' | 'insult';

interface Signal {
	name: string;
	category: Category;
	matches: (text: string) => boolean;
}

interface CompiledEntry {
	entry: string;
	category: Category;
	patterns: string[];
	isChinese: boolean;
}

export interface PromptScore {
	score: number;
	categories: Category[];
	matches: string[];
}

export interface TopWord {
	word: string;
	count: number;
}

export interface PolitenessBreakdown {
	score: number;
	prompts: number;
	nicePrompts: number;
	neutralPrompts: number;
	meanPrompts: number;
	insultPrompts: number;
	/** Prompts showing each kind of politeness, whatever their overall score. */
	politeKinds: Record<PoliteKind, number>;
}

export interface RankedUser {
	userId: string;
	score: number;
	prompts: number;
}

const wordSegmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stopwords = new Set(stopwordList.words);
const lexicon = uniqueEntries(POLITENESS_LEXICON.flatMap(compileLanguage));

/**
 * The prompt without what the user did not type as prose: code, links, mentions, citations, earlier Slack thread
 * messages, and prompts written by nao itself (onboarding, the filter fix button, and automation runs, which were
 * saved with the `web` source until November 2026). Slack emoji codes become the emoji they stand for.
 */
export function cleanPrompt(text: string): string {
	return MACHINE_PROMPT_PREFIXES.some((prefix) => text.startsWith(prefix))
		? ''
		: ownSlackMessage(text)
				.slice(0, MAX_PROMPT_CHARS)
				.replace(REMOVED_FROM_PROMPT, ' ')
				.replace(SLACK_EMOJI_CODE, (_code, name: string) => SLACK_EMOJIS[name] ?? ' ')
				.trim();
}

/** Counts the prompts using each word rather than every use, so one long paste cannot win. */
export function findTopWord(texts: string[]): TopWord | null {
	const counts = new Map<string, number>();
	for (const word of typedPrompts(texts).flatMap((text) => [...new Set(topWordCandidates(text))])) {
		counts.set(word, (counts.get(word) ?? 0) + 1);
	}

	let topWord: TopWord | null = null;
	for (const [word, count] of counts) {
		if (!topWord || count > topWord.count) {
			topWord = { word, count };
		}
	}
	return topWord;
}

export function scorePoliteness(texts: string[]): PolitenessBreakdown {
	const scores = typedPrompts(texts).map(scorePrompt);
	const nicePrompts = scores.filter((prompt) => prompt.score > 0).length;
	const meanPrompts = scores.filter((prompt) => prompt.score < 0).length;
	const ratio = (nicePrompts - meanPrompts) / (nicePrompts + meanPrompts + SCORE_SMOOTHING_PROMPTS);
	return {
		score: ratio >= 0 ? NEUTRAL_SCORE + 40 * ratio : NEUTRAL_SCORE + 60 * ratio,
		prompts: scores.length,
		nicePrompts,
		neutralPrompts: scores.length - nicePrompts - meanPrompts,
		meanPrompts,
		insultPrompts: countPromptsWith(scores, 'insult'),
		politeKinds: Object.fromEntries(POLITE_KINDS.map((kind) => [kind, countPromptsWith(scores, kind)])) as Record<
			PoliteKind,
			number
		>,
	};
}

/** "Nicer than X% of your colleagues": the share of the other ranked users with a lower score. */
export function rankByPoliteness(users: RankedUser[]): Map<string, number | null> {
	const ranked = users.filter((user) => user.prompts >= MIN_PROMPTS_FOR_RANK);
	return new Map(
		users.map((user) => {
			const colleagues = ranked.filter((other) => other.userId !== user.userId);
			if (user.prompts < MIN_PROMPTS_FOR_RANK || colleagues.length === 0) {
				return [user.userId, null];
			}
			const lower = colleagues.filter((other) => other.score < user.score).length;
			return [user.userId, Math.round((100 * lower) / colleagues.length)];
		}),
	);
}

export function politenessVerdict(score: number): string {
	if (score >= 80) {
		return 'Kind';
	}
	if (score >= 65) {
		return 'Polite';
	}
	if (score >= 60) {
		return 'Neutral';
	}
	return score >= 50 ? 'Direct' : 'Blunt';
}

/** Scores one prompt already passed through `cleanPrompt`, with the lexicon entries and signals it matched. */
export function scorePrompt(cleanText: string): PromptScore {
	const normalized = normalizeForMatching(cleanText);
	const segmented = ` ${segmentWords(cleanText.toLowerCase()).join(' ')} `;
	const countsNegative = cleanText.length <= MAX_NEGATIVE_PROMPT_LENGTH;
	const matched = lexicon.filter((entry) => matchesEntry(entry, entry.isChinese ? segmented : normalized));
	const found = [
		...matched
			.filter((entry) => !matched.some((longer) => containsEntry(longer, entry)))
			.map(({ category, entry }) => ({ category, name: entry })),
		...SIGNALS.filter((signal) => signal.matches(cleanText)),
	].filter(({ category }) => countsNegative || CATEGORY_WEIGHTS[category] > 0);
	return {
		score: found.reduce((sum, { category }) => sum + CATEGORY_WEIGHTS[category], 0),
		categories: [...new Set(found.map(({ category }) => category))],
		matches: found.map(({ category, name }) => `${category}: ${name}`),
	};
}

function countPromptsWith(scores: PromptScore[], category: Category): number {
	return scores.filter((prompt) => prompt.categories.includes(category)).length;
}

/** Cleaned prompts, without the ones repeating the previous prompt: a resend or a retry is not a new message. */
function typedPrompts(texts: string[]): string[] {
	const cleaned = texts.map(cleanPrompt).filter(Boolean);
	return cleaned.filter((text, index) => text.toLowerCase() !== cleaned[index - 1]?.toLowerCase());
}

/** A greeting only counts when it opens a request: a lone "hello" or "hello world" checks the app, it is not courtesy. */
function matchesEntry({ category, patterns }: CompiledEntry, text: string): boolean {
	if (category !== 'greeting') {
		return patterns.some((pattern) => text.includes(pattern));
	}
	return patterns.some(
		(pattern) => text.startsWith(pattern) && countWords(text.slice(pattern.length)) >= MIN_WORDS_AFTER_GREETING,
	);
}

/**
 * An entry inside a longer matched one does not count on its own: `cool shit` is praise, not swearing.
 * ponytail: compares entries, not positions, so `cool shit, this export is shit` drops both. Upgrade by matching
 * on word offsets.
 */
function containsEntry(longer: CompiledEntry, entry: CompiledEntry): boolean {
	return longer.patterns.some((outer) => entry.patterns.some((inner) => outer !== inner && outer.includes(inner)));
}

function countWords(text: string): number {
	return text.split(' ').filter(Boolean).length;
}

/** Slack prompts start with the thread messages the agent has not seen yet, written by other people. */
function ownSlackMessage(text: string): string {
	const markerIndex = text.lastIndexOf(SLACK_OWN_MESSAGE_MARKER);
	return text.startsWith(SLACK_THREAD_PREFIX) && markerIndex >= 0
		? text.slice(markerIndex + SLACK_OWN_MESSAGE_MARKER.length)
		: text;
}

function topWordCandidates(text: string): string[] {
	const normalized = text.toLowerCase().normalize('NFC').replaceAll('’', "'");
	return segmentWords(normalized)
		.map((word) => word.replace(ELISION, ''))
		.filter((word) => /\p{L}/u.test(word))
		.filter((word) => word.length >= (/\p{Script=Han}/u.test(word) ? 2 : 3))
		.filter((word) => !stopwords.has(word));
}

/** Several languages share words (`genial`, `idiot`), which must still count once per prompt. */
function uniqueEntries(entries: CompiledEntry[]): CompiledEntry[] {
	return [...new Map(entries.map((entry) => [`${entry.category}:${entry.entry}`, entry])).values()];
}

function compileLanguage({ language, ...categories }: LanguageLexicon): CompiledEntry[] {
	return (Object.keys(CATEGORY_WEIGHTS) as Category[]).flatMap((category) =>
		categories[category].map((entry) => compileEntry(language, category, entry)),
	);
}

/**
 * Entries match whole words, padded with spaces. A trailing `*` matches the start of a word, a leading `*` its end.
 * Chinese entries match whole segments, because the segmenter splits `傻逼` into `傻|逼`.
 */
function compileEntry(language: string, category: Category, entry: string): CompiledEntry {
	const start = entry.startsWith('*') ? '' : ' ';
	const end = entry.endsWith('*') ? '' : ' ';
	const word = entry.replace(/^\*|\*$/g, '');
	if (language === 'Chinese') {
		return { entry, category, patterns: [` ${segmentWords(word).join(' ')} `], isChinese: true };
	}
	const normalized = normalizeForMatching(word).trim();
	const prefixes = language === 'Hebrew' ? ['', ...HEBREW_PREFIXES] : [''];
	return {
		entry,
		category,
		patterns: prefixes.map((prefix) => `${start}${prefix}${normalized}${end}`),
		isChinese: false,
	};
}

function normalizeForMatching(text: string): string {
	const normalized = text
		.toLowerCase()
		.replaceAll('ß', 'ss')
		.normalize('NFD')
		.replace(/\p{M}/gu, '')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
	return ` ${normalized} `;
}

function segmentWords(text: string): string[] {
	return [...wordSegmenter.segment(text)].filter((segment) => segment.isWordLike).map((segment) => segment.segment);
}

/** All-caps titles, column names and SQL are not shouting: only an all-caps question or exclamation is. */
function isShouting(text: string): boolean {
	return (text.match(/\p{Lu}/gu)?.length ?? 0) >= 8 && !/\p{Ll}/u.test(text) && /[!?！？](?!=)/u.test(text);
}
