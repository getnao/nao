import { CODE_FENCE_PATTERN } from '@nao/shared/query-table';
import type { StreamTextTransform, TextStreamPart, ToolSet } from 'ai';

import type { QueryResult } from '../types/tools';
import { linkMarkdownTable } from './markdown-table-link';

type TextDeltaPart = Extract<TextStreamPart<ToolSet>, { type: 'text-delta' }>;

/**
 * Holds markdown tables back while they stream and swaps each one that shows a query result for a
 * `<query-table>` tag, so the UI, the saved message and the model's history all link the table to its query.
 */
export const linkQueryTablesStream = <TOOLS extends ToolSet>(
	queryResults: Map<string, QueryResult>,
): StreamTextTransform<TOOLS> => {
	return () => {
		const heldBackDeltas = new Map<string, TextDeltaPart>();
		const openFences = new Set<string>();
		const link = (markdown: string) => linkMarkdownTable(markdown, queryResults) ?? markdown;

		return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
			transform(part, controller) {
				if (part.type === 'text-delta') {
					const text = (heldBackDeltas.get(part.id)?.text ?? '') + part.text;
					const { ready, heldBack, isInFence } = splitHeldBackTables(text, link, openFences.has(part.id));
					if (isInFence) {
						openFences.add(part.id);
					} else {
						openFences.delete(part.id);
					}
					updateHeldBackDelta(heldBackDeltas, { ...part, text: heldBack });
					enqueueText(controller, { ...part, text: ready });
					return;
				}

				if (part.type === 'text-end') {
					flushHeldBackDelta(controller, heldBackDeltas.get(part.id), link);
					heldBackDeltas.delete(part.id);
					openFences.delete(part.id);
				}
				controller.enqueue(part);
			},
			flush(controller) {
				for (const delta of heldBackDeltas.values()) {
					flushHeldBackDelta(controller, delta, link);
				}
			},
		});
	};
};

/**
 * Splits the text that can stream now from the markdown table, or the line that may open one, still streaming.
 * Tables inside code fences are examples, so they stream as written.
 */
function splitHeldBackTables(
	text: string,
	link: (markdown: string) => string,
	startsInFence: boolean,
): { ready: string; heldBack: string; isInFence: boolean } {
	const lines = text.split('\n');
	const unfinishedLine = lines.pop() ?? '';
	let ready = '';
	let tableLines: string[] = [];
	let isInFence = startsInFence;

	for (const line of lines) {
		if (!isInFence && isTableLine(line)) {
			tableLines.push(line);
			continue;
		}
		if (tableLines.length > 0) {
			ready += `${link(tableLines.join('\n'))}\n`;
			tableLines = [];
		}
		if (CODE_FENCE_PATTERN.test(line)) {
			isInFence = !isInFence;
		}
		ready += `${line}\n`;
	}

	if (tableLines.length > 0) {
		return { ready, heldBack: [...tableLines, unfinishedLine].join('\n'), isInFence };
	}
	return couldOpenBlockLine(unfinishedLine, isInFence)
		? { ready, heldBack: unfinishedLine, isInFence }
		: { ready: ready + unfinishedLine, heldBack: '', isInFence };
}

function flushHeldBackDelta<TOOLS extends ToolSet>(
	controller: TransformStreamDefaultController<TextStreamPart<TOOLS>>,
	delta: TextDeltaPart | undefined,
	link: (markdown: string) => string,
): void {
	if (!delta) {
		return;
	}
	const trailingSpace = /\s*$/.exec(delta.text)?.[0] ?? '';
	const body = delta.text.slice(0, delta.text.length - trailingSpace.length);
	const text = body.split('\n').every(isTableLine) ? link(body) + trailingSpace : delta.text;
	enqueueText(controller, { ...delta, text });
}

function isTableLine(line: string): boolean {
	return line.trimStart().startsWith('|');
}

/** A line still streaming that may turn out to open a table, or to open or close a code fence. */
function couldOpenBlockLine(line: string, isInFence: boolean): boolean {
	const trimmed = line.trimStart();
	if (/^[`~]/.test(trimmed)) {
		return true;
	}
	if (isInFence) {
		return false;
	}
	return trimmed === '' ? line.length > 0 : trimmed.startsWith('|');
}

function updateHeldBackDelta(heldBackDeltas: Map<string, TextDeltaPart>, heldBack: TextDeltaPart): void {
	if (heldBack.text) {
		heldBackDeltas.set(heldBack.id, heldBack);
	} else {
		heldBackDeltas.delete(heldBack.id);
	}
}

function enqueueText<TOOLS extends ToolSet>(
	controller: TransformStreamDefaultController<TextStreamPart<TOOLS>>,
	delta: TextDeltaPart,
): void {
	if (delta.text) {
		controller.enqueue(delta);
	}
}
