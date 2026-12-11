import { memo } from 'react';
import { Streamdown } from 'streamdown';
import { CONTEXT_FILE_TAG, normalizeCitationMarkers, STORY_REFERENCE_TAG, stripAssistantTags } from '@nao/shared';
import { parseQueryTableLine } from '@nao/shared/query-table';
import type { QueryTable } from '@nao/shared/query-table';

import { CitationPopover } from '@/components/citation-popover';
import { MarkdownTable } from '@/components/chat-messages/markdown-table';
import { QueryTableTag } from '@/components/chat-messages/query-table-tag';
import { StoryReferenceCard, StoryReferenceLink } from '@/components/chat-messages/story-reference-card';
import { StreamingMarkdown } from '@/components/chat-messages/streaming-markdown';
import { ContactSupportButton } from '@/components/contact-support-dialog';
import { ContextFileLink } from '@/components/context-file-link';
import { FileChip } from '@/components/file-chip';
import { isStoredFilePath } from '@/lib/attachments';
import { markdownPlugins } from '@/lib/markdown';
import { markdownLinkSafety } from '@/components/external-link-dialog';

type AssistantTextSegment =
	| { type: 'markdown'; text: string }
	| { type: 'story-reference'; storyId: string; title: string }
	| { type: 'query-table'; tag: string; table: QueryTable };

const CLOBBER_PREFIX = 'user-content-';
const SETTLED_COMPONENTS = {
	table: MarkdownTableRenderer,
	'contact-support': ContactSupportRenderer,
	'citation-number': CitationNumberRenderer,
	'saved-file': SavedFileRenderer,
	[CONTEXT_FILE_TAG]: ContextFileRenderer,
	[STORY_REFERENCE_TAG]: StoryReferenceRenderer,
};
const STREAMING_COMPONENTS = {
	table: MarkdownTableRenderer,
	'contact-support': ContactSupportRenderer,
};
const ALLOWED_TAGS = {
	'contact-support': [],
	'citation-number': ['id', 'column'],
	'saved-file': ['path'],
	[CONTEXT_FILE_TAG]: ['path', 'lines'],
	[STORY_REFERENCE_TAG]: ['id'],
};
const LITERAL_TAG_CONTENT = ['contact-support', 'citation-number', 'saved-file', CONTEXT_FILE_TAG, STORY_REFERENCE_TAG];
const STORY_REFERENCE_LINE_PATTERN = new RegExp(
	`^\\s*<${STORY_REFERENCE_TAG}\\s+id\\s*=\\s*["']([^"'\\s]+)["']\\s*>([^<\\r\\n]*)</${STORY_REFERENCE_TAG}\\s*>\\s*$`,
);
const INLINE_CODE_PATTERN = /(?<![\\`])`([^`\r\n]+)`(?!`)/g;
const SUPPORT_LINK_PATTERN =
	/\[([^\]\r\n]+)\]\(\s*<?mailto:support@getnao\.io>?(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^)\r\n]*\)))?\s*\)/gi;
const SAVED_FILE_ELEMENT_PATTERN =
	/^<saved-file\s+path\s*=\s*(?:"[^"\r\n]+"|'[^'\r\n]+')\s*>[^`\r\n]*?<\/saved-file\s*>$/;
const SAVED_FILE_TAG_START = '<saved-file';
const RTL_CHAR_PATTERN = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LTR_LETTER_PATTERN = /[A-Za-z\u00C0-\u024F\u0370-\u052F]/;

export const AssistantTextWithCitation = memo(({ text, isStreaming }: { text: string; isStreaming: boolean }) => {
	const segments = isStreaming
		? splitAssistantBlocks(text, { withStoryCards: false })
		: splitAssistantBlocks(
				replaceSupportLinks(
					unwrapBacktickedSavedFiles(normalizeCitationMarkers(placeMessageActionsLast(text))),
				),
				{ withStoryCards: true },
			);
	return (
		<>
			{segments.map((segment, index) => (
				<AssistantTextSegmentView key={index} segment={segment} isStreaming={isStreaming} />
			))}
		</>
	);
});

function AssistantTextSegmentView({ segment, isStreaming }: { segment: AssistantTextSegment; isStreaming: boolean }) {
	switch (segment.type) {
		case 'story-reference':
			return <StoryReferenceCard storyId={segment.storyId} title={segment.title} />;
		case 'query-table':
			return <QueryTableTag tag={segment.tag} table={segment.table} />;
		case 'markdown':
			return isStreaming ? (
				<StreamingMarkdown
					allowedTags={ALLOWED_TAGS}
					components={STREAMING_COMPONENTS}
					literalTagContent={LITERAL_TAG_CONTENT}
					text={segment.text}
					transform={prepareStreamingMarkdown}
				/>
			) : (
				<SettledMarkdown markdown={segment.text} />
			);
	}
}

function SettledMarkdown({ markdown }: { markdown: string }) {
	const mode = hasMixedBidiText(markdown) ? 'streaming' : 'static';
	return (
		<Streamdown
			mode={mode}
			parseIncompleteMarkdown={false}
			linkSafety={markdownLinkSafety}
			className='assistant-markdown'
			dir='auto'
			plugins={markdownPlugins}
			allowedTags={ALLOWED_TAGS}
			literalTagContent={LITERAL_TAG_CONTENT}
			components={SETTLED_COMPONENTS}
		>
			{markdown}
		</Streamdown>
	);
}

function hasMixedBidiText(markdown: string): boolean {
	return RTL_CHAR_PATTERN.test(markdown) && LTR_LETTER_PATTERN.test(markdown);
}

function placeMessageActionsLast(markdown: string): string {
	return markdown
		.replace(
			'You’ve finished the Jaffle Shop preview. [Set up your own project](/onboarding) to keep chatting. This conversation is saved.',
			'You’ve used all the requests available for this example project. Let’s set up your own project and chat with your own data!',
		)
		.replace(
			'Your progress is safe, and the setup actions on this page still work. [Contact support](mailto:support@getnao.io) if you need help debugging your setup.',
			'Your progress is safe. If you need help completing setup.\n\n[Contact support](mailto:support@getnao.io)',
		);
}

function unwrapBacktickedSavedFiles(markdown: string): string {
	return transformMarkdownOutsideCodeBlocks(markdown, (line) =>
		line.replace(INLINE_CODE_PATTERN, (match, value: string) => (isSavedFileElement(value) ? value : match)),
	);
}

function replaceSupportLinks(markdown: string): string {
	return transformMarkdownOutsideCodeBlocks(markdown, (line) =>
		transformOutsideInlineCode(line, (text) =>
			text.replace(SUPPORT_LINK_PATTERN, '<contact-support>$1</contact-support>'),
		),
	);
}

function prepareStreamingMarkdown(markdown: string): string {
	return replaceSupportLinks(transformMarkdownOutsideCodeBlocks(markdown, suppressBacktickedSavedFiles));
}

function suppressBacktickedSavedFiles(line: string): string {
	let result = '';
	let offset = 0;

	while (offset < line.length) {
		const backtickOffset = line.indexOf('`', offset);
		if (backtickOffset === -1) {
			return result + stripAssistantTags(line.slice(offset));
		}

		if (!isSingleUnescapedBacktick(line, backtickOffset)) {
			result += stripAssistantTags(line.slice(offset, backtickOffset + 1));
			offset = backtickOffset + 1;
			continue;
		}

		result += stripAssistantTags(line.slice(offset, backtickOffset));
		const closingBacktickOffset = findClosingBacktick(line, backtickOffset + 1);
		if (closingBacktickOffset === -1) {
			return couldStartSavedFileTag(line.slice(backtickOffset + 1))
				? result
				: result + stripAssistantTags(line.slice(backtickOffset));
		}
		const value = line.slice(backtickOffset + 1, closingBacktickOffset);
		if (!isSavedFileElement(value)) {
			result += line.slice(backtickOffset, closingBacktickOffset + 1);
		}
		offset = closingBacktickOffset + 1;
	}

	return result;
}

function isSavedFileElement(value: string): boolean {
	return SAVED_FILE_ELEMENT_PATTERN.test(value);
}

function couldStartSavedFileTag(value: string): boolean {
	if (!value.startsWith('<')) {
		return false;
	}

	if (SAVED_FILE_TAG_START.startsWith(value)) {
		return true;
	}

	if (!value.startsWith(SAVED_FILE_TAG_START)) {
		return false;
	}

	const nextCharacter = value[SAVED_FILE_TAG_START.length];
	return nextCharacter === undefined || nextCharacter === '>' || /\s/.test(nextCharacter);
}

function findClosingBacktick(line: string, offset: number): number {
	for (let index = offset; index < line.length; index += 1) {
		if (line[index] === '`' && isSingleUnescapedBacktick(line, index)) {
			return index;
		}
	}

	return -1;
}

function isSingleUnescapedBacktick(line: string, offset: number): boolean {
	return line[offset - 1] !== '\\' && line[offset - 1] !== '`' && line[offset + 1] !== '`';
}

function transformOutsideInlineCode(line: string, transform: (text: string) => string): string {
	let result = '';
	let offset = 0;
	for (const match of line.matchAll(INLINE_CODE_PATTERN)) {
		const matchOffset = match.index;
		result += transform(line.slice(offset, matchOffset));
		result += match[0];
		offset = matchOffset + match[0].length;
	}
	return result + transform(line.slice(offset));
}

function transformMarkdownOutsideCodeBlocks(markdown: string, transformLine: (line: string) => string): string {
	return splitMarkdownLines(markdown)
		.map(({ text, isCode }) => (isCode ? text : transformLine(text)))
		.join('\n');
}

/**
 * Query tables, and story references once the answer settles, written on a line of their own become
 * blocks between the markdown around them.
 */
function splitAssistantBlocks(
	markdown: string,
	{ withStoryCards }: { withStoryCards: boolean },
): AssistantTextSegment[] {
	const segments: AssistantTextSegment[] = [];
	let markdownLines: string[] = [];
	const flushMarkdown = () => {
		if (markdownLines.length > 0) {
			segments.push({ type: 'markdown', text: markdownLines.join('\n') });
			markdownLines = [];
		}
	};

	for (const { text, isCode } of splitMarkdownLines(markdown)) {
		const block = isCode ? null : readBlockLine(text, withStoryCards);
		if (!block) {
			markdownLines.push(text);
			continue;
		}
		flushMarkdown();
		segments.push(block);
	}
	flushMarkdown();
	return segments;
}

function readBlockLine(line: string, withStoryCards: boolean): AssistantTextSegment | null {
	const queryTable = parseQueryTableLine(line);
	if (queryTable) {
		return { type: 'query-table', ...queryTable };
	}
	const storyReference = withStoryCards ? STORY_REFERENCE_LINE_PATTERN.exec(line) : null;
	return storyReference
		? { type: 'story-reference', storyId: storyReference[1], title: storyReference[2].trim() }
		: null;
}

function splitMarkdownLines(markdown: string): { text: string; isCode: boolean }[] {
	let fence: { marker: string; length: number } | undefined;

	return markdown.split('\n').map((text) => {
		const fenceMarker = getFenceMarker(text);
		if (fence) {
			if (fenceMarker?.marker === fence.marker && fenceMarker.length >= fence.length && fenceMarker.isClosing) {
				fence = undefined;
			}
			return { text, isCode: true };
		}

		if (fenceMarker) {
			fence = fenceMarker;
			return { text, isCode: true };
		}

		return { text, isCode: /^(?: {4}|\t)/.test(text) };
	});
}

function getFenceMarker(line: string): { marker: string; length: number; isClosing: boolean } | undefined {
	const match = /^(?:(?: {0,3}>[ \t]?)|(?: {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+))* {0,3}(`{3,}|~{3,})(.*)\r?$/.exec(line);
	if (!match) {
		return undefined;
	}

	const marker = match[1][0];
	return {
		marker,
		length: match[1].length,
		isClosing: match[2].trim().length === 0,
	};
}

/** A file the answer hands over. One nao cannot reach stays as the text the model wrote. */
function SavedFileRenderer({ path, children }: any) {
	const label = asText(children);
	const filePath = asText(path);
	if (!isStoredFilePath(filePath)) {
		return <>{label || filePath}</>;
	}

	return <FileChip path={filePath} label={label || undefined} className='mx-0.5' />;
}

function ContextFileRenderer({ path, lines, children }: any) {
	return <ContextFileLink path={asText(path)} lines={asText(lines)} label={asText(children)} />;
}

function StoryReferenceRenderer({ id, children }: any) {
	const storyId = stripClobberPrefix(asText(id));
	if (!storyId) {
		return <>{children}</>;
	}
	return <StoryReferenceLink storyId={storyId}>{children}</StoryReferenceLink>;
}

const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function MarkdownTableRenderer({ node, className }: any) {
	return <MarkdownTable node={node} className={className} />;
}

function ContactSupportRenderer({ children }: any) {
	return <ContactSupportButton>{children}</ContactSupportButton>;
}

function CitationNumberRenderer({ id, column, children }: any) {
	return (
		<span className='inline-block align-baseline mx-1'>
			<CitationPopover
				value={String(children)}
				queryId={stripClobberPrefix(String(id))}
				column={String(column)}
			/>
		</span>
	);
}

function stripClobberPrefix(value: string): string {
	return value.startsWith(CLOBBER_PREFIX) ? value.slice(CLOBBER_PREFIX.length) : value;
}
