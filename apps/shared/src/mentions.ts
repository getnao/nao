export const SKILL_MENTION_TRIGGER = '/';
export const DATABASE_MENTION_TRIGGER = '@';
export const STORY_REFERENCE_MENTION_TRIGGER = DATABASE_MENTION_TRIGGER;
/** Marks a cited story element in a message: `❝[n]` stands for the message's n-th citation. */
export const CITATION_MENTION_TRIGGER = '❝';
export const SHARED_WITH_ME_FOLDER_ID = '__shared_with_me__';

const CITATION_TOKEN = new RegExp(`${CITATION_MENTION_TRIGGER}\\[([^\\]\\s]+)\\]`, 'g');

const STORY_REFERENCE_PREFIX = 'story:';
const STORY_REFERENCE_TOKEN = mentionToken(STORY_REFERENCE_PREFIX);
const STORY_FOLDER_REFERENCE_PREFIX = 'story-folder:';
const STORY_FOLDER_REFERENCE_TOKEN = mentionToken(STORY_FOLDER_REFERENCE_PREFIX);
const STORY_OR_FOLDER_REFERENCE_TOKEN = new RegExp(
	`@\\[(${STORY_FOLDER_REFERENCE_PREFIX}|${STORY_REFERENCE_PREFIX})([^\\]\\s]+)\\]`,
	'g',
);
const SCHEMA_REFERENCE_PREFIX = 'schema:';
const CHART_REFERENCE_PREFIX = 'chart:';
const QUERY_REFERENCE_PREFIX = 'query:';
const FILE_REFERENCE_PREFIX = 'file:';
const CONNECTOR_REFERENCE_PREFIX = 'connector:';
/** Unlike other ids, a server name may hold spaces. */
const CONNECTOR_REFERENCE_TOKEN = new RegExp(`@\\[${CONNECTOR_REFERENCE_PREFIX}([^\\]]+)\\]`, 'g');
const CHART_OR_QUERY_REFERENCE_TOKEN = new RegExp(
	`@\\[(${CHART_REFERENCE_PREFIX}|${QUERY_REFERENCE_PREFIX})([^\\]\\s]+)\\]`,
	'g',
);
const REFERENCE_MENTION_TOKEN = new RegExp(`${DATABASE_MENTION_TRIGGER}\\[([^\\]\\s]+)\\]`, 'g');
const SKILL_MENTION_TOKEN = new RegExp(`${SKILL_MENTION_TRIGGER}\\[([^\\]\\s]+)\\]`, 'g');

export function quoteCitationTokens(text: string, citations: { text: string }[]): string {
	return text.replace(CITATION_TOKEN, (token, position: string) => {
		const citation = citations[Number(position) - 1];
		return citation ? `“${citation.text.replace(/\s+/g, ' ').trim()}”` : token;
	});
}

export function toStoryReferenceMentionId(storyId: string): string {
	return `${STORY_REFERENCE_PREFIX}${storyId}`;
}

export function isStoryReferenceMentionId(mentionId: string): boolean {
	return mentionId.startsWith(STORY_REFERENCE_PREFIX);
}

export function getStoryIdFromMentionId(mentionId: string): string | null {
	return isStoryReferenceMentionId(mentionId) ? mentionId.slice(STORY_REFERENCE_PREFIX.length) : null;
}

/** Ids of the stories a message references with `@[story:<id>]`, in order of first appearance. */
export function extractStoryReferenceIds(text: string): string[] {
	return extractTokenIds(text, STORY_REFERENCE_TOKEN);
}

export function replaceStoryAndFolderReferences(
	text: string,
	replace: { story: (storyId: string) => string; folder: (folderId: string) => string },
): string {
	return text.replace(STORY_OR_FOLDER_REFERENCE_TOKEN, (_token, prefix: string, id: string) =>
		prefix === STORY_FOLDER_REFERENCE_PREFIX ? replace.folder(id) : replace.story(id),
	);
}

/** A story folder mention references every story inside the folder and its subfolders. */
export function toStoryFolderMentionId(folderId: string): string {
	return `${STORY_FOLDER_REFERENCE_PREFIX}${folderId}`;
}

export function isStoryFolderMentionId(mentionId: string): boolean {
	return mentionId.startsWith(STORY_FOLDER_REFERENCE_PREFIX);
}

export function extractStoryFolderReferenceIds(text: string): string[] {
	return extractTokenIds(text, STORY_FOLDER_REFERENCE_TOKEN);
}

/** A schema mention references every table of the schema. */
export function toSchemaMentionId(database: string, schema: string): string {
	return `${SCHEMA_REFERENCE_PREFIX}${database}.${schema}`;
}

export function isSchemaMentionId(mentionId: string): boolean {
	return mentionId.startsWith(SCHEMA_REFERENCE_PREFIX);
}

/** The `database.schema` key of a schema mention. */
export function getSchemaKeyFromMentionId(mentionId: string): string | null {
	return isSchemaMentionId(mentionId) ? mentionId.slice(SCHEMA_REFERENCE_PREFIX.length) : null;
}

/** A chart, table or map the agent displayed in the conversation, by the id of its tool call. */
export function toChartMentionId(toolCallId: string): string {
	return `${CHART_REFERENCE_PREFIX}${toolCallId}`;
}

/** A query result of the conversation, by its query id. */
export function toQueryMentionId(queryId: string): string {
	return `${QUERY_REFERENCE_PREFIX}${queryId}`;
}

/** A file of the user's storage; picking it attaches the file instead of leaving a mention in the message. */
export function toFileMentionId(path: string): string {
	return `${FILE_REFERENCE_PREFIX}${path}`;
}

export function getFilePathFromMentionId(mentionId: string): string | null {
	return mentionId.startsWith(FILE_REFERENCE_PREFIX) ? mentionId.slice(FILE_REFERENCE_PREFIX.length) : null;
}

/** An MCP server the user wants nao to use, by its name in `mcp.json`. */
export function toConnectorMentionId(server: string): string {
	return `${CONNECTOR_REFERENCE_PREFIX}${server}`;
}

export function getConnectorFromMentionId(mentionId: string): string | null {
	return mentionId.startsWith(CONNECTOR_REFERENCE_PREFIX) ? mentionId.slice(CONNECTOR_REFERENCE_PREFIX.length) : null;
}

/** Names of the MCP servers a message mentions with `@[connector:<name>]`, in order of first appearance. */
export function extractConnectorMentions(text: string): string[] {
	return extractTokenIds(text, CONNECTOR_REFERENCE_TOKEN);
}

export function replaceChartAndQueryReferences(
	text: string,
	replace: { chart: (toolCallId: string) => string; query: (queryId: string) => string },
): string {
	return text.replace(CHART_OR_QUERY_REFERENCE_TOKEN, (_token, prefix: string, id: string) =>
		prefix === CHART_REFERENCE_PREFIX ? replace.chart(id) : replace.query(id),
	);
}

/** A table is mentioned by its fully qualified name, the only `@` reference without a prefix. */
export function isTableMentionId(mentionId: string): boolean {
	return ![
		STORY_REFERENCE_PREFIX,
		STORY_FOLDER_REFERENCE_PREFIX,
		SCHEMA_REFERENCE_PREFIX,
		CHART_REFERENCE_PREFIX,
		QUERY_REFERENCE_PREFIX,
		FILE_REFERENCE_PREFIX,
		CONNECTOR_REFERENCE_PREFIX,
	].some((prefix) => mentionId.startsWith(prefix));
}

/** Ids of the stories, story folders, schemas and tables a message references with `@[<id>]`, in order of first appearance. */
export function extractReferenceMentionIds(text: string): string[] {
	return extractTokenIds(text, REFERENCE_MENTION_TOKEN);
}

/** Names of the skills a message mentions with `/[<name>]`, in order of first appearance. */
export function extractSkillMentionNames(text: string): string[] {
	return extractTokenIds(text, SKILL_MENTION_TOKEN);
}

/** Matches `@[<prefix><id>]` in a message, capturing the id. */
function mentionToken(prefix: string): RegExp {
	return new RegExp(`@\\[${prefix}([^\\]\\s]+)\\]`, 'g');
}

function extractTokenIds(text: string, token: RegExp): string[] {
	return [...new Set([...text.matchAll(token)].map((match) => match[1]))];
}
