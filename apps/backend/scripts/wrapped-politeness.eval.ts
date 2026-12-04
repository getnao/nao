import fs from 'fs';

import { cleanPrompt, type PromptScore, scorePrompt } from '../src/utils/wrapped-scoring';

const MAX_PREVIEW_LENGTH = 200;

/**
 * Scores the prompts of a CSV export (first column, with a header row) one by one, to review the politeness meter
 * on real messages. Keep exports outside the repository: they contain customer data.
 *
 * Usage: npm run -w @nao/backend wrapped:eval -- ~/Downloads/messages.csv > report.txt
 */
const csvPath = process.argv[2];
if (!csvPath) {
	console.error('Usage: npm run -w @nao/backend wrapped:eval -- <messages.csv>');
	process.exit(1);
}

const prompts = [
	...new Set(
		parseCsv(fs.readFileSync(csvPath, 'utf8'))
			.slice(1)
			.map((row) => cleanPrompt(row[0] ?? '')),
	),
];
const scored = prompts.filter(Boolean).map((text) => ({ text, ...scorePrompt(text) }));
const nice = scored.filter((prompt) => prompt.score > 0);
const mean = scored.filter((prompt) => prompt.score < 0);

console.log(
	`${prompts.length} unique prompts: ${nice.length} nice, ${scored.length - nice.length - mean.length} neutral, ${mean.length} mean, ${prompts.length - scored.length} dropped by cleanPrompt`,
);
printMatchCounts(scored);
printPrompts('Mean prompts', mean);
printPrompts('Nice prompts', nice);

function printMatchCounts(prompts: PromptScore[]) {
	const counts = new Map<string, number>();
	for (const match of prompts.flatMap((prompt) => prompt.matches)) {
		counts.set(match, (counts.get(match) ?? 0) + 1);
	}
	console.log('\nMatches');
	for (const [match, count] of [...counts].sort((a, b) => b[1] - a[1])) {
		console.log(`  ${String(count).padStart(5)}  ${match}`);
	}
}

function printPrompts(title: string, prompts: (PromptScore & { text: string })[]) {
	console.log(`\n${title}`);
	for (const prompt of prompts.sort((a, b) => a.score - b.score)) {
		console.log(`  [${prompt.score}] ${prompt.matches.join(', ')}  |  ${preview(prompt.text)}`);
	}
}

function preview(text: string): string {
	const oneLine = text.replace(/\s*\n\s*/g, ' ⏎ ');
	return oneLine.length > MAX_PREVIEW_LENGTH ? `${oneLine.slice(0, MAX_PREVIEW_LENGTH)}…` : oneLine;
}

/** RFC 4180: quoted fields may hold commas, line breaks and doubled quotes. */
function parseCsv(content: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let inQuotes = false;
	for (let index = 0; index < content.length; index++) {
		const char = content[index];
		if (inQuotes && char === '"' && content[index + 1] === '"') {
			field += '"';
			index++;
		} else if (char === '"') {
			inQuotes = !inQuotes;
		} else if (!inQuotes && char === ',') {
			row.push(field);
			field = '';
		} else if (!inQuotes && (char === '\n' || char === '\r')) {
			if (char === '\r' && content[index + 1] === '\n') {
				index++;
			}
			rows.push([...row, field]);
			row = [];
			field = '';
		} else {
			field += char;
		}
	}
	if (field || row.length) {
		rows.push([...row, field]);
	}
	return rows;
}
