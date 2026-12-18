import type { StoryFormat } from '@nao/shared/types';

export interface StorySummary {
	id: string;
	title: string;
	author: string | null;
	format: StoryFormat;
	pinned: boolean;
	certified: boolean;
	editable: boolean;
	updatedAt: string;
}

export interface StoryFile {
	path: string;
	content: string;
	/** Left out of a prompt that has no room for it, as opposed to a file that is empty. */
	omitted?: boolean;
}

export interface StoryQuery {
	queryId: string;
	databaseId?: string;
	sql: string;
	output?: StoryQueryOutput;
}

/** The rows the user sees in a story shared with its owner's row-level data rights, which its SQL run by them would not return. */
export interface StoryQueryOutput {
	columns: string[];
	rows: unknown[];
	rowCount: number;
}

/** A story with its content: the markdown of a classic story, or the published files of a custom one. */
export interface StoryDetails extends StorySummary {
	version: number;
	code: string;
	files: StoryFile[];
	queries: StoryQuery[];
}
