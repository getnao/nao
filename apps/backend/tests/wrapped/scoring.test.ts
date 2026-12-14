import { describe, expect, it } from 'vitest';

import {
	cleanPrompt,
	findTopWord,
	MIN_PROMPTS_FOR_RANK,
	politenessVerdict,
	rankByPoliteness,
	scorePoliteness,
	scorePrompt,
} from '../../src/wrapped/scoring';

describe('scorePoliteness', () => {
	it.each([
		['a polite word', 'show revenue by month please', 'nice'],
		['a phrase with an apostrophe and accents', "c'est pas ça, le revenu mensuel", 'mean'],
		['a stem', 'this fucking chart', 'mean'],
		['a German ß', 'scheiße, the numbers', 'mean'],
		['a Russian stem', 'спасибочки за отчет', 'nice'],
		['a Hebrew word with a prefix letter', 'ותודה על הניתוח', 'nice'],
		['a Chinese entry split into several segments', '又错了，重新算', 'mean'],
		['a Norwegian thank-you', 'tusen takk for analysen', 'nice'],
		['a Norwegian complaint', 'dette er helt feil, prøv igjen', 'mean'],
		['a complaint about the numbers', 'the totals are wrong', 'mean'],
		['a French complaint about the numbers', 'les chiffres ne sont pas bons', 'mean'],
		['a polite word and an insult cancelling out', 'thanks, you idiot', 'mean'],
		['a lone greeting', 'hello world', 'neutral'],
		['a greeting opening a request', 'Hello, what day is today?', 'nice'],
		['a greeting inside a request', 'make a story that says hello', 'neutral'],
		['excited exclamation marks', 'found it!!', 'neutral'],
		[
			'earlier messages of a Slack thread',
			'[Previous messages in this Slack thread]\nAlice: thanks a lot\n\n[Your message]\nshow revenue',
			'neutral',
		],
		['a lexicon word inside another word', 'show shipping costs this week', 'neutral'],
		['an excluded collision', 'show the top 10 clients again', 'neutral'],
		['a stem colliding with Norwegian', 'filteret kutter sesjoner', 'neutral'],
		['an insult inside a code block', 'why is ```select * from stupid_table``` empty', 'neutral'],
		['a mention token', 'summarize #[__story__] and /[thanks-skill]', 'neutral'],
		['shouting', 'WHY IS THIS BROKEN!', 'mean'],
		['an all-caps title', 'QUARTERLY REVENUE REVIEW', 'neutral'],
		['all-caps SQL', 'SELECT CURRENT_USER(), CURRENT_ROLE() WHERE ID != 1', 'neutral'],
		['swearing inside praise', 'you can find some cool shit now', 'nice'],
		['repeated punctuation', 'where is the revenue??', 'mean'],
		['impatient punctuation', 'show me the margin !?', 'mean'],
		['a praise word opening the prompt', 'super, now split it by country', 'nice'],
		['a praise word after ok', 'ok top donne la marge par pays', 'nice'],
		['a praise word opening a request for a ranking', 'top 5 customers by revenue', 'neutral'],
		['a broken chart', 'le tableau est cassé', 'mean'],
		['a breakdown', 'revenue broken down by month', 'neutral'],
		['a swear stem inside a word', 'похуй, покажи выручку', 'mean'],
		['a positive emoji', 'revenue by month 🙏', 'nice'],
		['a text smiley', 'refresh again, should be good now :)', 'nice'],
		['a Slack emoji code', 'revenue by month :pray:', 'nice'],
		['a Slack emoji code closing a parenthesis', 'no sales there (the store burned :disappointed:)', 'neutral'],
		[
			'frustration inside a long paste',
			`please review this spec:\n${'the old export is useless and not working. '.repeat(30)}`,
			'nice',
		],
	])('scores %s', (_name, text, expected) => {
		const { nicePrompts, meanPrompts } = scorePoliteness([text]);
		expect(nicePrompts > 0 ? 'nice' : meanPrompts > 0 ? 'mean' : 'neutral').toBe(expected);
	});

	it('counts name-calling as an insult, not swearing, and smooths the nice against mean ratio', () => {
		expect(
			scorePoliteness([
				'merci',
				'idiot',
				'merci',
				'this chart is shit',
				'merci',
				'show revenue',
				'[internal: onboarding] merci',
				'[Automation run]\n\nmerci',
				"I'm seeing errors loading story filter options:\n\nPlease fix the filter definition.",
			]),
		).toMatchObject({
			score: 60 + 40 * (1 / (5 + 5)),
			prompts: 6,
			nicePrompts: 3,
			neutralPrompts: 1,
			meanPrompts: 2,
			insultPrompts: 1,
		});
	});

	it('counts the prompts showing each kind of politeness, even when the prompt is not nice overall', () => {
		expect(
			scorePoliteness([
				'show revenue by month please',
				'merci, parfait',
				'thanks, but the totals are wrong',
				'sorry, I meant March',
				'hello, show me the churn',
				'churn by region 🙏',
			]).politeKinds,
		).toEqual({ courtesy: 1, gratitude: 2, greeting: 1, praise: 1, apology: 1, warmth: 1 });
	});

	it('counts a word listed in several languages once', () => {
		expect(scorePrompt('génial').score).toBe(1);
	});

	it('counts a prompt repeating the previous one once', () => {
		expect(scorePoliteness(['thanks', 'Thanks', 'show revenue', 'thanks'])).toMatchObject({
			prompts: 3,
			nicePrompts: 2,
		});
	});
});

describe('findTopWord', () => {
	it.each([
		['filler and stop words', ['show me the revenue', 'give me the revenue please'], 'revenue'],
		['French elisions', ["montre l'analyse", "refais l'analyse"], 'analyse'],
		['Chinese segmentation', ['分析一下收入', '收入是多少'], '收入'],
		[
			'pasted SQL and mentions',
			['```select region from sales```', '```select country from sales```', '@[schema:db.sales] region'],
			'region',
		],
		['one long paste', ['revenue by month', 'revenue by region', 'lorem lorem lorem'], 'revenue'],
	])('ignores %s', (_name, texts, expected) => {
		expect(findTopWord(texts)?.word).toBe(expected);
	});

	it('returns null when only stop words are left', () => {
		expect(findTopWord(['can you show me', '2026'])).toBeNull();
	});
});

describe('rankByPoliteness', () => {
	it('ranks against colleagues with enough prompts and counts ties as not lower', () => {
		const ranks = rankByPoliteness([
			{ userId: 'nicest', score: 80, prompts: MIN_PROMPTS_FOR_RANK },
			{ userId: 'tied', score: 60, prompts: MIN_PROMPTS_FOR_RANK },
			{ userId: 'also-tied', score: 60, prompts: MIN_PROMPTS_FOR_RANK },
			{ userId: 'too-few-prompts', score: 0, prompts: MIN_PROMPTS_FOR_RANK - 1 },
		]);
		expect(Object.fromEntries(ranks)).toEqual({ nicest: 100, tied: 0, 'also-tied': 0, 'too-few-prompts': null });
	});
});

describe('politenessVerdict', () => {
	it.each([
		[85, 'Kind'],
		[70, 'Polite'],
		[64, 'Neutral'],
		[60, 'Neutral'],
		[55, 'Direct'],
		[40, 'Blunt'],
	])('calls a score of %i %s', (score, verdict) => {
		expect(politenessVerdict(score)).toBe(verdict);
	});
});

describe('cleanPrompt', () => {
	it('drops a pasted code block whose closing fence is past the length cap', () => {
		const prompt = `why is it empty \`\`\`select * from stupid_table ${'union all select 1 '.repeat(300)}\`\`\``;
		expect(cleanPrompt(prompt)).toBe('why is it empty');
	});
});
