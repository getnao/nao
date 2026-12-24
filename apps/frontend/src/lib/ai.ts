import {
	isToolUIPart as isToolUIPartAi,
	isStaticToolUIPart as isStaticToolUIPartAi,
	getStaticToolName as getStaticToolNameAi,
	getToolName as getToolNameAi,
} from 'ai';
import { isImageMediaType } from '@nao/shared/attachments';
import type { ReasoningUIPart, ToolUIPart } from 'ai';
import type { UseChatHelpers } from '@ai-sdk/react';
import type { UITools, UIToolPart, UIMessage, UIMessagePart, StaticToolName } from '@nao/backend/chat';
import type { ImageUploadData } from '@nao/shared/attachments';
import type { ToolCallDensity } from '@nao/shared/types';
import type {
	GroupablePart,
	ToolGroupPart,
	QueryGroupPart,
	StoryStatusPart,
	StoryQueryGroupPart,
	StoryQueryGroupItem,
	GroupedMessagePart,
	MessageGroup,
	WorkFoldPart,
} from '@/types/ai';
import type { DynamicToolName } from '@/components/tool-calls';
import { ONBOARDING_CARD_TOOLS } from '@/components/tool-calls/onboarding/card-tools';
import { getStoryToolPartSlug } from '@/lib/story.utils';

/** The ID used for new chats not yet persisted to the db. */
export const NEW_CHAT_ID = 'new-chat';

/** Check if a tool has reached its final state (no more actions needed). A preliminary output is streamed progress, not a final state. */
export const isToolSettled = (part: UIToolPart) => {
	if (part.state === 'output-available') {
		return part.preliminary !== true;
	}
	return part.state === 'output-denied' || part.state === 'output-error';
};

/** Check if a message part is a tool part (static or dynamic). */
export const isToolUIPart = isToolUIPartAi<UITools>;

/** Check if a message part is a static tool part (tools with known types at compile time). */
export const isStaticToolUIPart = isStaticToolUIPartAi<UITools>;

/** Get the name of a static tool part. Returns a key of the UITools type. */
export const getStaticToolName = getStaticToolNameAi<UITools>;

/** Get the name of any tool part (static or dynamic). Returns a string. */
export const getToolName = getToolNameAi;

export const isToolInputStreaming = (part: ToolUIPart) => {
	return part.state === 'input-streaming';
};

/**
 * Check if the agent is actively generating content (streaming text or executing tools).
 * Returns true if any part is streaming or any tool is not yet settled.
 */
export const checkIsAgentRunning = (agent: Pick<UseChatHelpers<UIMessage>, 'status'>) => {
	return agent.status === 'streaming' || agent.status === 'submitted';
};

/** Tools that should NOT be collapsed (important UI elements), per density setting. */
const COMPACT_NON_COLLAPSIBLE_TOOLS: (StaticToolName | DynamicToolName)[] = [
	'story',
	'display_chart',
	'display_map',
	'page_render',
	'suggest_follow_ups',
	'clarification',
	...ONBOARDING_CARD_TOOLS,
];

const NON_COLLAPSIBLE_TOOLS_BY_DENSITY: Record<ToolCallDensity, (StaticToolName | DynamicToolName)[]> = {
	hidden: COMPACT_NON_COLLAPSIBLE_TOOLS,
	focused: COMPACT_NON_COLLAPSIBLE_TOOLS,
	compact: COMPACT_NON_COLLAPSIBLE_TOOLS,
	detailed: [
		'story',
		'task',
		'execute_sql',
		'execute_semantic_query',
		'query_app_db',
		'record_recommendation',
		'display_chart',
		'display_map',
		'page_render',
		'suggest_follow_ups',
		'clarification',
		'codemode',
		'execute_sandboxed_code',
		...ONBOARDING_CARD_TOOLS,
	],
};

/** Check if a part is a reasoning part */
export const isReasoningPart = (part: GroupedMessagePart): part is ReasoningUIPart => {
	return part.type === 'reasoning';
};

const QUERY_TOOL_NAMES: string[] = ['execute_sql', 'execute_semantic_query'];

/** Visuals that keep the sentence introducing them in the focused density. */
const CAPTIONED_TOOL_NAMES: string[] = ['display_chart', 'display_map'];

export const isQueryToolPart = (part: GroupedMessagePart): part is UIToolPart => {
	return isMessagePart(part) && isToolUIPart(part) && QUERY_TOOL_NAMES.includes(getToolName(part));
};

export const isStoryToolPart = (part: GroupedMessagePart): part is UIToolPart<'story'> => {
	return part.type === 'tool-story';
};

/** Story tools report an ordinary failure in their output rather than as a tool error. */
export const isFailedToolPart = (part: GroupablePart): boolean => {
	if (isReasoningPart(part)) {
		return false;
	}
	return part.state === 'output-error' || (isStoryToolPart(part) && !!part.output?.error);
};

/** Claude returns the note it writes before a tool call as a reasoning part; the backend tags it so it counts as readable content. */
export const isProgressUpdatePart = (part: UIMessagePart): part is ReasoningUIPart => {
	return isReasoningPart(part) && part.providerMetadata?.anthropic?.progressUpdate === true;
};

export const isToolGroupPart = (part: GroupedMessagePart): part is ToolGroupPart => {
	return part.type === 'tool-group';
};

export const isQueryGroupPart = (part: GroupedMessagePart): part is QueryGroupPart => {
	return part.type === 'query-group';
};

export const isStoryStatusPart = (part: GroupedMessagePart): part is StoryStatusPart => {
	return part.type === 'story-status';
};

export const isStoryQueryGroupPart = (part: GroupedMessagePart): part is StoryQueryGroupPart => {
	return part.type === 'story-query-group';
};

export const isWorkFoldPart = (part: GroupedMessagePart): part is WorkFoldPart => {
	return part.type === 'work-fold';
};

const isGroupPart = (
	part: GroupedMessagePart,
): part is ToolGroupPart | QueryGroupPart | StoryQueryGroupPart | WorkFoldPart => {
	return isToolGroupPart(part) || isQueryGroupPart(part) || isStoryQueryGroupPart(part) || isWorkFoldPart(part);
};

/** A part the message carries as-is, rather than one derived while grouping. */
const isMessagePart = (part: GroupedMessagePart): part is UIMessagePart => {
	return !isGroupPart(part) && !isStoryStatusPart(part);
};

export const areGroupedMessagePartsEqual = (left: GroupedMessagePart, right: GroupedMessagePart): boolean => {
	if (isStoryQueryGroupPart(left) || isStoryQueryGroupPart(right)) {
		return (
			isStoryQueryGroupPart(left) &&
			isStoryQueryGroupPart(right) &&
			areGroupedMessagePartArraysEqual(left.parts, right.parts)
		);
	}

	if (isGroupPart(left) || isGroupPart(right)) {
		return (
			isGroupPart(left) &&
			isGroupPart(right) &&
			left.type === right.type &&
			'parts' in left &&
			'parts' in right &&
			areGroupedMessagePartArraysEqual(left.parts, right.parts)
		);
	}

	if (isStoryStatusPart(left) || isStoryStatusPart(right)) {
		return isStoryStatusPart(left) && isStoryStatusPart(right) && areToolPartsEqual(left.part, right.part);
	}

	if (isToolUIPart(left) || isToolUIPart(right)) {
		return isToolUIPart(left) && isToolUIPart(right) && areToolPartsEqual(left, right);
	}

	if (left.type === 'text' && right.type === 'text') {
		const leftState = 'state' in left ? left.state : undefined;
		const rightState = 'state' in right ? right.state : undefined;
		return left.text === right.text && leftState === rightState;
	}

	if (left.type === 'reasoning' && right.type === 'reasoning') {
		const leftState = 'state' in left ? left.state : undefined;
		const rightState = 'state' in right ? right.state : undefined;
		return left.text === right.text && leftState === rightState;
	}

	return false;
};

export const areGroupedMessagePartArraysEqual = (left: GroupedMessagePart[], right: GroupedMessagePart[]): boolean => {
	return left.length === right.length && left.every((part, index) => areGroupedMessagePartsEqual(part, right[index]));
};

/**
 * Keys grouped parts by their first underlying part, which stays put as later parts stream in or regroup.
 * Tool parts use their tool call id; other parts use their rank among parts of the same type.
 */
export const getGroupedPartKeys = (parts: GroupedMessagePart[]): string[] => {
	const countByType = new Map<string, number>();
	const keyLeaf = (leaf: GroupedMessagePart): string => {
		const toolCallId = getLeafToolCallId(leaf);
		if (toolCallId) {
			return toolCallId;
		}
		const rank = countByType.get(leaf.type) ?? 0;
		countByType.set(leaf.type, rank + 1);
		return `${leaf.type}-${rank}`;
	};
	return parts.map((part) => flattenGroupedPart(part).map(keyLeaf)[0]);
};

const flattenGroupedPart = (part: GroupedMessagePart): GroupedMessagePart[] => {
	return isGroupPart(part) ? part.parts.flatMap(flattenGroupedPart) : [part];
};

const getLeafToolCallId = (part: GroupedMessagePart): string | undefined => {
	if (isStoryStatusPart(part)) {
		return part.part.toolCallId;
	}
	return !isGroupPart(part) && isToolUIPart(part) ? part.toolCallId : undefined;
};

/**
 * Groups consecutive collapsible parts (tools and reasoning) into 'tool-group' parts.
 * Non-collapsible tools (depending on the density setting) and other message parts are returned as-is.
 */
export const groupToolCalls = (parts: UIMessagePart[], density: ToolCallDensity = 'detailed'): GroupedMessagePart[] => {
	const result: GroupedMessagePart[] = [];
	let currentGroup: GroupablePart[] = [];

	const flushGroup = () => {
		if (currentGroup.length > 0) {
			if (currentGroup.length === 1) {
				// Single item - don't group
				result.push(currentGroup[0]);
			} else {
				result.push({ type: 'tool-group', parts: [...currentGroup] });
			}
			currentGroup = [];
		}
	};

	for (const [index, rawPart] of parts.entries()) {
		if (isSettledEmptyReasoning(rawPart) || isProgressUpdateShownAsText(rawPart, parts[index + 1])) {
			continue;
		}
		const next = parts[index + 1];
		if (next && isCleanPagePreview(rawPart)) {
			continue;
		}
		const part = hidePageNote(foldsWork(density) ? showCaptionAsText(rawPart, next) : rawPart, next);
		if (isPartGroupable(part, density)) {
			currentGroup.push(part);
		} else if (
			part.type === 'text' ||
			part.type === 'data-compaction' ||
			part.type === 'data-compactionSummaryStarted' ||
			part.type === 'data-steer' ||
			isToolUIPart(part)
		) {
			flushGroup();
			result.push(part);
		}
	}

	flushGroup();
	const grouped = groupAdjacentStoryQueries(collapseSupersededStoryActions(groupConsecutiveQueries(result)));
	return foldsWork(density) ? foldWork(grouped) : grouped;
};

/** The agent's own check of a page: once it passed, the page it leads to is all there is to see. */
const isCleanPagePreview = (part: UIMessagePart): boolean => {
	return (
		part.type === 'tool-page_preview' &&
		part.state === 'output-available' &&
		part.output.errors.length === 0 &&
		!part.output.preview_unavailable
	);
};

/** What the agent writes just before it shows a page is about its check ("This renders correctly"), so it reads as work. */
const hidePageNote = (part: UIMessagePart, next: UIMessagePart | undefined): UIMessagePart => {
	return part.type === 'text' && next?.type === 'tool-page_render'
		? { type: 'reasoning', text: part.text, state: 'done' }
		: part;
};

const foldsWork = (density: ToolCallDensity): boolean => {
	return density === 'focused' || density === 'hidden';
};

/** Claude writes the sentence introducing a chart as a progress update, which would otherwise fold away with the work. */
const showCaptionAsText = (part: UIMessagePart, next: UIMessagePart | undefined): UIMessagePart => {
	if (!isProgressUpdatePart(part) || !next || !isCaptionedPart(next)) {
		return part;
	}
	return { type: 'text', text: part.text, state: 'done' };
};

/**
 * Folds each stretch of work (tools, reasoning, notes, superseded story actions) into one part placed where the work started.
 * Answers, visuals and the sentence introducing each visual stay visible; a steer starts a new fold.
 */
const foldWork = (parts: GroupedMessagePart[]): GroupedMessagePart[] => {
	const segments = splitAtSteers(parts);
	return segments.flatMap((segment, index) => foldSegment(segment, index === segments.length - 1));
};

const splitAtSteers = (parts: GroupedMessagePart[]): GroupedMessagePart[][] => {
	const segments: GroupedMessagePart[][] = [[]];
	for (const part of parts) {
		if (part.type === 'data-steer') {
			segments.push([]);
		}
		segments[segments.length - 1].push(part);
	}
	return segments;
};

const foldSegment = (segment: GroupedMessagePart[], isLatestSegment: boolean): GroupedMessagePart[] => {
	const count = segment.length;
	if (count === 0) {
		return segment;
	}

	const isWork = new Uint8Array(count);
	let hasFoldableAfter = false;
	let firstWorkIndex = -1;
	let lastWorkIndex = -1;

	for (let index = count - 1; index >= 0; index--) {
		const part = segment[index];
		const foldable = isFoldablePart(part);
		const work =
			part.type === 'text'
				? hasFoldableAfter && !(index + 1 < count && isCaptionedPart(segment[index + 1]))
				: foldable;
		if (work) {
			isWork[index] = 1;
			firstWorkIndex = index;
			if (lastWorkIndex === -1) {
				lastWorkIndex = index;
			}
		}
		if (foldable) {
			hasFoldableAfter = true;
		}
	}

	if (firstWorkIndex === -1) {
		return segment;
	}

	const foldedParts: GroupablePart[] = [];
	const visibleBefore: GroupedMessagePart[] = [];
	const visibleAfter: GroupedMessagePart[] = [];

	for (let index = 0; index < count; index++) {
		const part = segment[index];
		if (isWork[index]) {
			for (const folded of toFoldedParts(part)) {
				foldedParts.push(folded);
			}
		} else if (index < firstWorkIndex) {
			visibleBefore.push(part);
		} else {
			visibleAfter.push(part);
		}
	}

	const fold: WorkFoldPart = {
		type: 'work-fold',
		parts: foldedParts,
		endsWithWork: isLatestSegment && lastWorkIndex === count - 1,
	};
	return [...visibleBefore, fold, ...visibleAfter];
};

const isFoldablePart = (part: GroupedMessagePart): boolean => {
	return (
		isToolGroupPart(part) ||
		isQueryGroupPart(part) ||
		isStoryStatusPart(part) ||
		isStoryQueryGroupPart(part) ||
		isReasoningPart(part) ||
		(isMessagePart(part) && isToolUIPart(part) && isPartGroupable(part, 'focused'))
	);
};

const isCaptionedPart = (part: GroupedMessagePart): boolean => {
	return isMessagePart(part) && isToolUIPart(part) && CAPTIONED_TOOL_NAMES.includes(getToolName(part));
};

/** Notes written between tool calls read as reasoning inside the fold, and superseded story actions as their story call. */
const toFoldedParts = (part: GroupedMessagePart): GroupablePart[] => {
	if (isToolGroupPart(part) || isQueryGroupPart(part)) {
		return part.parts;
	}
	if (isStoryStatusPart(part)) {
		return [part.part];
	}
	if (isStoryQueryGroupPart(part)) {
		return part.parts.map(unwrapStoryStatus);
	}
	if (part.type === 'text') {
		return [{ type: 'reasoning', text: part.text, state: 'done' }];
	}
	return isReasoningPart(part) || (isMessagePart(part) && isToolUIPart(part)) ? [part] : [];
};

const unwrapStoryStatus = (item: StoryQueryGroupItem): GroupablePart => {
	return isStoryStatusPart(item) ? item.part : item;
};

/** Several queries in a row read as one step rather than a stack of cards. */
const groupConsecutiveQueries = (parts: GroupedMessagePart[]): GroupedMessagePart[] => {
	const result: GroupedMessagePart[] = [];
	let index = 0;

	while (index < parts.length) {
		const part = parts[index];
		if (!isQueryToolPart(part)) {
			result.push(part);
			index++;
			continue;
		}

		const { run, end } = collectQueryRun(parts, index);
		if (run.filter(isQueryToolPart).length > 1) {
			result.push({ type: 'query-group', parts: run });
		} else {
			result.push(...run);
		}
		index = end;
	}

	return result;
};

const collectQueryRun = (parts: GroupedMessagePart[], start: number): { run: GroupablePart[]; end: number } => {
	const run: GroupablePart[] = [];
	let pendingReasoning: ReasoningUIPart[] = [];
	let end = start;

	for (let index = start; index < parts.length; index++) {
		const part = parts[index];
		const reasoningParts = getReasoningParts(part);
		if (isQueryToolPart(part)) {
			run.push(...pendingReasoning, part);
			pendingReasoning = [];
			end = index + 1;
		} else if (reasoningParts) {
			pendingReasoning.push(...reasoningParts);
		} else {
			break;
		}
	}

	return { run, end };
};

/** Several notes in a row arrive already wrapped in a tool group, which should not break a run of queries. */
const getReasoningParts = (part: GroupedMessagePart): ReasoningUIPart[] | null => {
	if (isReasoningPart(part)) {
		return [part];
	}
	if (isToolGroupPart(part) && part.parts.every(isReasoningPart)) {
		return part.parts.filter(isReasoningPart);
	}
	return null;
};

/** Several actions on one story read as one artifact: only the latest keeps its card, earlier ones become status lines. */
const collapseSupersededStoryActions = (parts: GroupedMessagePart[]): GroupedMessagePart[] => {
	const storyKeys = getStoryKeys(parts);
	const latestIndexByStory = new Map<string, number>();
	for (const [index, storyKey] of storyKeys.entries()) {
		if (storyKey) {
			latestIndexByStory.set(storyKey, index);
		}
	}

	return parts.map((part, index) => {
		const storyKey = storyKeys[index];
		if (!isStoryToolPart(part) || !storyKey || latestIndexByStory.get(storyKey) === index) {
			return part;
		}
		return { type: 'story-status', part };
	});
};

/**
 * Stories of other chats may share a slug, so story calls are told apart by story id.
 * A call that reached no story, such as a failed create, falls back on its slug.
 */
const getStoryKeys = (parts: GroupedMessagePart[]): (string | undefined)[] => {
	const storyIdBySlug = new Map<string, string>();
	for (const part of parts) {
		if (isStoryToolPart(part) && part.output?.story_id) {
			storyIdBySlug.set(part.output.id, part.output.story_id);
		}
	}

	return parts.map((part) => {
		if (!isStoryToolPart(part)) {
			return undefined;
		}
		const slug = getStoryToolPartSlug(part);
		return part.output?.story_id ?? (slug && (storyIdBySlug.get(slug) ?? slug));
	});
};

const groupAdjacentStoryQueries = (parts: GroupedMessagePart[]): GroupedMessagePart[] => {
	const result: GroupedMessagePart[] = [];
	let index = 0;

	while (index < parts.length) {
		const part = parts[index];
		if (isStoryActivityPart(part)) {
			const { run, end, hasStoryStatus, queryCount } = collectStoryActivityRun(parts, index);
			const storyStatusCount = run.filter(isStoryStatusPart).length;
			if (hasStoryStatus && (queryCount > 0 || storyStatusCount > 1)) {
				result.push({ type: 'story-query-group', parts: run });
			} else {
				result.push(...parts.slice(index, end));
			}
			index = end;
			continue;
		}

		result.push(part);
		index++;
	}

	return result;
};

const collectStoryActivityRun = (
	parts: GroupedMessagePart[],
	start: number,
): { run: (GroupablePart | StoryStatusPart)[]; end: number; hasStoryStatus: boolean; queryCount: number } => {
	const run: (GroupablePart | StoryStatusPart)[] = [];
	let hasStoryStatus = false;
	let queryCount = 0;
	let end = start;

	for (let index = start; index < parts.length; index++) {
		const part = parts[index];
		if (!isStoryActivityPart(part)) {
			break;
		}

		if (isStoryStatusPart(part)) {
			run.push(part);
			hasStoryStatus = true;
		} else {
			const queryParts = getQueryCollectionParts(part);
			run.push(...queryParts);
			queryCount += queryParts.filter(isQueryToolPart).length;
		}
		end = index + 1;
	}

	return { run, end, hasStoryStatus, queryCount };
};

const isStoryActivityPart = (
	part: GroupedMessagePart | undefined,
): part is StoryStatusPart | QueryGroupPart | UIToolPart => {
	return !!part && (isStoryStatusPart(part) || isQueryCollectionPart(part));
};

const isQueryCollectionPart = (part: GroupedMessagePart | undefined): part is QueryGroupPart | UIToolPart => {
	return !!part && (isQueryGroupPart(part) || isQueryToolPart(part));
};

const getQueryCollectionParts = (part: QueryGroupPart | UIToolPart): GroupablePart[] => {
	return isQueryGroupPart(part) ? part.parts : [part];
};

/** Some providers emit reasoning parts without any readable text (redacted or encrypted reasoning). */
const isSettledEmptyReasoning = (part: UIMessagePart): boolean => {
	return isReasoningPart(part) && part.state !== 'streaming' && part.text.trim() === '';
};

/** Older messages repeat the note Claude wrote before `suggest_follow_ups` as the visible answer, which makes the note redundant. */
const isProgressUpdateShownAsText = (part: UIMessagePart, next: UIMessagePart | undefined): boolean => {
	return isProgressUpdatePart(part) && next?.type === 'text' && next.text.trim() === part.text.trim();
};

/** Check if a message part should be collapsed (tool or reasoning) */
export const isPartGroupable = (part: UIMessagePart, density: ToolCallDensity = 'detailed'): part is GroupablePart => {
	if (isReasoningPart(part)) {
		return true;
	}
	if (isToolUIPart(part)) {
		const toolName = getToolName(part);
		const nonCollapsibleTools =
			NON_COLLAPSIBLE_TOOLS_BY_DENSITY[density] ?? NON_COLLAPSIBLE_TOOLS_BY_DENSITY.detailed;
		return !nonCollapsibleTools.includes(toolName as StaticToolName);
	}
	return false;
};

export const haveSameToolCallIds = <T extends { toolCallId: string }>(left: T[], right: T[]): boolean => {
	return left.length === right.length && left.every((item, index) => item.toolCallId === right[index].toolCallId);
};

export const areToolPartsEqual = (left: UIToolPart, right: UIToolPart): boolean => {
	const leftOutput = 'output' in left ? left.output : undefined;
	const rightOutput = 'output' in right ? right.output : undefined;
	const leftErrorText = 'errorText' in left ? left.errorText : undefined;
	const rightErrorText = 'errorText' in right ? right.errorText : undefined;
	const outputsAreEqual =
		isToolSettled(left) && isToolSettled(right)
			? getOutputRevision(left) === getOutputRevision(right)
			: leftOutput === rightOutput;

	return (
		left.type === right.type &&
		getToolName(left) === getToolName(right) &&
		left.toolCallId === right.toolCallId &&
		left.state === right.state &&
		areStructurallyEqual(left.input, right.input) &&
		outputsAreEqual &&
		leftErrorText === rightErrorText
	);
};

const getOutputRevision = (part: UIToolPart): unknown => {
	const output = 'output' in part ? part.output : undefined;
	return output && typeof output === 'object' && 'revision' in output ? output.revision : undefined;
};

export const areStructurallyEqual = (left: unknown, right: unknown): boolean => {
	return compareStructuralValues(left, right, new WeakMap());
};

const compareStructuralValues = (
	left: unknown,
	right: unknown,
	seenPairs: WeakMap<object, WeakSet<object>>,
): boolean => {
	if (Object.is(left, right)) {
		return true;
	}
	if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) {
		return false;
	}

	const leftIsArray = Array.isArray(left);
	const rightIsArray = Array.isArray(right);
	if (leftIsArray || rightIsArray) {
		if (!leftIsArray || !rightIsArray || left.length !== right.length) {
			return false;
		}
		if (hasSeenPair(left, right, seenPairs)) {
			return true;
		}
		return left.every((value, index) => compareStructuralValues(value, right[index], seenPairs));
	}

	if (!isPlainObject(left) || !isPlainObject(right)) {
		return false;
	}
	if (hasSeenPair(left, right, seenPairs)) {
		return true;
	}

	const leftKeys = Object.keys(left);
	const rightKeys = Object.keys(right);
	return (
		leftKeys.length === rightKeys.length &&
		leftKeys.every(
			(key) =>
				Object.prototype.hasOwnProperty.call(right, key) &&
				compareStructuralValues(left[key], right[key], seenPairs),
		)
	);
};

const hasSeenPair = (left: object, right: object, seenPairs: WeakMap<object, WeakSet<object>>): boolean => {
	const seenRights = seenPairs.get(left);
	if (seenRights?.has(right)) {
		return true;
	}
	if (seenRights) {
		seenRights.add(right);
	} else {
		seenPairs.set(left, new WeakSet([right]));
	}
	return false;
};

const isPlainObject = (value: object): value is Record<string, unknown> => {
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
};

export const getLastFollowUpSuggestionsToolCall = (
	messages: UIMessage[],
): UIToolPart<'suggest_follow_ups'> | undefined => {
	const lastMessageParts = [...(messages.at(-1)?.parts ?? [])].reverse();
	const followUpSuggestionsToolCallPart = lastMessageParts.find((p) => p.type === 'tool-suggest_follow_ups');
	if (!followUpSuggestionsToolCallPart) {
		return undefined;
	}
	return followUpSuggestionsToolCallPart;
};

export const getMessageText = (message: UIMessage): string => {
	return message.parts
		.filter((part) => part.type === 'text')
		.map((part) => part.text)
		.join('\n');
};

export const ONBOARDING_CONTEXT_REQUEST_PREFIX = '[internal:onboarding-context-request]';

export const isOnboardingContextRequestMessage = (message: UIMessage): boolean => {
	return message.role === 'user' && getMessageText(message).startsWith(ONBOARDING_CONTEXT_REQUEST_PREFIX);
};

export const getMessageImages = (message: UIMessage): { url: string; mediaType: string }[] => {
	return getFileParts(message)
		.filter((part) => part.mediaType.startsWith('image/'))
		.map((part) => ({ url: part.url, mediaType: part.mediaType }));
};

/** Attachments kept in permanent storage, whose URL is the path the agent reads them from. */
export const getMessageDocuments = (message: UIMessage): { path: string; mediaType: string; filename: string }[] => {
	return getFileParts(message)
		.filter((part) => !part.mediaType.startsWith('image/'))
		.map((part) => ({
			path: part.url,
			mediaType: part.mediaType,
			filename: part.filename ?? (part.url.split('/').pop() as string),
		}));
};

/** Attachments are numbered rather than keyed by URL, since an image URL can hold a whole `data:` payload. */
export const getAttachmentRevealTargetId = (messageId: string, kind: 'image' | 'document', index: number): string => {
	return `${messageId}:${kind}-${index}`;
};

export const getAttachmentRevealTargetIds = (message: UIMessage): string[] => {
	return [
		...getMessageImages(message).map((_, index) => getAttachmentRevealTargetId(message.id, 'image', index)),
		...getMessageDocuments(message).map((_, index) => getAttachmentRevealTargetId(message.id, 'document', index)),
	];
};

export const extractDocumentPathsFromMessage = (message: UIMessage): string[] => {
	return getMessageDocuments(message).map((document) => document.path);
};

const getFileParts = (message: UIMessage): Extract<UIMessagePart, { type: 'file' }>[] => {
	return message.parts.filter((part): part is Extract<UIMessagePart, { type: 'file' }> => part.type === 'file');
};

/** Extracts base64 image data from optimistic `data:` file parts for the upload payload. */
export const extractImagesFromMessage = (message: UIMessage): ImageUploadData[] => {
	return getFileParts(message)
		.filter((part) => part.mediaType.startsWith('image/') && part.url.startsWith('data:'))
		.flatMap((part) => {
			if (!isImageMediaType(part.mediaType)) {
				return [];
			}
			const commaIdx = part.url.indexOf(',');
			return [
				{
					mediaType: part.mediaType,
					data: commaIdx >= 0 ? part.url.slice(commaIdx + 1) : part.url,
				},
			];
		});
};

/**
 * Resolves image file parts into upload payloads. Handles optimistic `data:` URLs and
 * persisted `/i/{id}` URLs (fetched and re-encoded so edit/resend can reuse them).
 */
export const resolveImagesFromMessage = async (message: UIMessage): Promise<ImageUploadData[]> => {
	const imageParts = getFileParts(message).filter((part) => part.mediaType.startsWith('image/'));
	const images = await Promise.all(imageParts.map(imageUploadDataFromFilePart));
	return images.filter((image): image is ImageUploadData => image !== null);
};

async function imageUploadDataFromFilePart(
	part: Extract<UIMessagePart, { type: 'file' }>,
): Promise<ImageUploadData | null> {
	if (part.url.startsWith('data:')) {
		if (!isImageMediaType(part.mediaType)) {
			return null;
		}
		const commaIdx = part.url.indexOf(',');
		return {
			mediaType: part.mediaType,
			data: commaIdx >= 0 ? part.url.slice(commaIdx + 1) : part.url,
		};
	}

	const response = await fetch(part.url);
	if (!response.ok) {
		throw new Error(`Failed to load attached image (${response.status})`);
	}
	const blob = await response.blob();
	const mediaType = isImageMediaType(part.mediaType)
		? part.mediaType
		: isImageMediaType(blob.type)
			? blob.type
			: null;
	if (!mediaType) {
		return null;
	}
	return { mediaType, data: await blobToBase64(blob) };
}

function blobToBase64(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onloadend = () => {
			const dataUrl = reader.result as string;
			resolve(dataUrl.split(',')[1] ?? '');
		};
		reader.onerror = reject;
		reader.readAsDataURL(blob);
	});
}

/** Group messages into user and response (assistant) messages. */
export const groupMessages = (messages: UIMessage[]): MessageGroup[] => {
	const groups: MessageGroup[] = [];
	for (let i = 0; i < messages.length; ) {
		const msg = messages[i++];
		if (msg.role !== 'user') {
			const lastGroup = groups.at(-1);
			if (lastGroup) {
				lastGroup.assistantMessages.push(msg);
			} else {
				groups.push({ userMessage: null, assistantMessages: [msg] });
			}
			continue;
		}
		const group: MessageGroup = { userMessage: msg, assistantMessages: [] };
		while (i < messages.length && messages[i].role === 'assistant') {
			group.assistantMessages.push(messages[i]);
			i++;
		}
		groups.push(group);
	}
	return groups;
};

export const getLastAssistantMessageId = (messages: UIMessage[]): string | undefined => {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === 'assistant') {
			return messages[i].id;
		}
	}
	return undefined;
};

export const getLastUserMessageIdx = (messages: UIMessage[]): number | undefined => {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === 'user') {
			return i;
		}
	}
	return undefined;
};

export const getTextFromUserMessageOrThrow = (message: UIMessage): string => {
	if (message.role !== 'user') {
		throw new Error('Message is not a user message.');
	}
	const textPart = message.parts.find((part) => part.type === 'text');
	if (!textPart) {
		return '';
	}
	return textPart.text;
};

export const checkAssistantMessageHasContent = (message: UIMessage): boolean => {
	return message.parts.some(
		(part) =>
			part.type !== 'step-start' &&
			part.type !== 'tool-suggest_follow_ups' &&
			(part.type !== 'reasoning' || isProgressUpdatePart(part)) &&
			part.type !== 'data-newChat' &&
			part.type !== 'data-newUserMessage',
	);
};

export function parseBudgetError(error: Error | undefined): string | null {
	return parseCodedError(error, 'BUDGET_EXCEEDED');
}

type ManagedCreditsError = {
	message: string;
	requiredBalanceMicroUsd: number;
};

export function parseManagedCreditsError(error: Error | undefined): ManagedCreditsError | null {
	const message = parseCodedError(error, 'MANAGED_CREDITS_EXHAUSTED');
	const payload = parseErrorPayload(error);
	if (
		!message ||
		!payload ||
		!Number.isSafeInteger(payload.requiredBalanceMicroUsd) ||
		(payload.requiredBalanceMicroUsd as number) <= 0
	) {
		return null;
	}
	return {
		message,
		requiredBalanceMicroUsd: payload.requiredBalanceMicroUsd as number,
	};
}

export function hasManagedCreditsForRequest(
	balanceMicroUsd: number | undefined,
	requiredBalanceMicroUsd: number,
): boolean {
	return balanceMicroUsd !== undefined && balanceMicroUsd >= requiredBalanceMicroUsd;
}

export type ChatAllowanceExhaustedScope = 'example' | 'onboarding';

export function parseChatAllowanceExhaustedError(error: Error | undefined): ChatAllowanceExhaustedScope | null {
	if (parseCodedError(error, 'EXAMPLE_CHAT_ALLOWANCE_EXHAUSTED')) {
		return 'example';
	}
	if (parseCodedError(error, 'ONBOARDING_CHAT_ALLOWANCE_EXHAUSTED')) {
		return 'onboarding';
	}
	return null;
}

export function usesChatAllowance(hasProject: boolean, mode: string | undefined): boolean {
	return !hasProject || mode === 'example' || mode === 'onboarding';
}

const ONBOARDING_COMPLETE_ERROR = 'Onboarding conversations are unavailable after project setup';

export function isOnboardingCompleteError(error: Error | undefined): boolean {
	return error?.message.includes(ONBOARDING_COMPLETE_ERROR) === true;
}

function parseCodedError(error: Error | undefined, code: string): string | null {
	const parsed = parseErrorPayload(error);
	if (!error || parsed?.code !== code) {
		return null;
	}
	return typeof parsed.error === 'string'
		? parsed.error
		: typeof parsed.message === 'string'
			? parsed.message
			: error.message;
}

function parseErrorPayload(error: Error | undefined): Record<string, unknown> | null {
	if (!error) {
		return null;
	}
	try {
		const parsed: unknown = JSON.parse(error.message);
		return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}
