import type { z } from 'zod';

export const CONTEXT_CONFIG_FILENAME = 'nao_config.yaml';

export const TOOL_LABELS: Record<string, string> = {
	'tool-read': 'file',
	'tool-search': 'search',
	'tool-grep': 'search',
	'tool-list': 'folder',
	'tool-execute_sql': 'query',
	'tool-execute_semantic_query': 'query',
	'tool-task': 'subagent',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function debounce<T extends (...args: any[]) => any>(func: T, delay: number): (...args: Parameters<T>) => void {
	let timeout: ReturnType<typeof setTimeout>;
	return (...args: Parameters<T>) => {
		clearTimeout(timeout);
		timeout = setTimeout(() => {
			func(...args);
		}, delay);
	};
}

/** Reads a value stored as JSON text or as an already-parsed object; anything unreadable is null. */
export function parseStoredJson<Schema extends z.ZodType>(raw: unknown, schema: Schema): z.output<Schema> | null {
	const value = typeof raw === 'string' ? safeJsonParse(raw) : raw;
	if (value === null || typeof value !== 'object') {
		return null;
	}
	const result = schema.safeParse(value);
	return result.success ? result.data : null;
}

/** Uppercases the first letter of each word, treating accented letters as part of the word. */
export function capitalizeWords(text: string): string {
	return text.replace(/(^|[^\p{L}\p{M}\p{N}_])(\p{L})/gu, (_match, separator: string, letter: string) => {
		return separator + letter.toUpperCase();
	});
}

/** `crypto.randomUUID` only exists on HTTPS and localhost; `crypto.getRandomValues` also works over plain HTTP. */
export function randomUUID(): string {
	if (typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6] & 0x0f) | 0x40;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function joinWithAnd(items: string[]): string {
	if (items.length < 2) {
		return items[0] ?? '';
	}
	return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

export function withoutUndefined<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

function safeJsonParse(raw: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
}
