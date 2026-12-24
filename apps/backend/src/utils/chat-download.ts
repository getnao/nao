import type { DateFormatSettings } from '@nao/shared/date';
import { pageRender } from '@nao/shared/tools';
import type { DownloadFormat } from '@nao/shared/types';

import { getQueryDataFromCode } from '../queries/shared-story.queries';
import { renderPageImage } from '../services/inline-page';
import type { UIMessage, UIMessagePart, UIToolPart } from '../types/chat';
import { buildChatStoryCode, type ChatStoryCodeOptions } from './chat-story-code';
import { buildDownloadResponse } from './story-download';

export interface ChatDownloadInput {
	chatId: string;
	projectId: string | null;
	title: string;
	createdAt?: number;
	updatedAt?: number;
	messages: UIMessage[];
	format: DownloadFormat;
	includeErrors?: boolean;
	includeSql?: boolean;
	includeCode?: boolean;
	dateFormat?: DateFormatSettings | null;
}

/**
 * Renders a whole chat conversation to a downloadable file (PDF/HTML) by
 * reusing the story rendering pipeline: the conversation is turned into story
 * code, its query results are rehydrated from the chat history, and charts are
 * drawn as SVGs in the generated document.
 */
export async function buildChatDownloadResponse(
	input: ChatDownloadInput,
): Promise<{ data: string; filename: string; mimeType: string }> {
	const codeOptions: ChatStoryCodeOptions = {
		includeErrors: input.includeErrors,
		includeSql: input.includeSql,
		includeCode: input.includeCode,
		pageImages: await renderPageImages(input),
	};
	const code = buildChatStoryCode(
		input.messages,
		{ title: input.title, createdAt: input.createdAt, updatedAt: input.updatedAt },
		codeOptions,
	);
	const queryData = await getQueryDataFromCode(input.chatId, code);
	return buildDownloadResponse(input.format, input.title, code, queryData, input.dateFormat, null, null);
}

/** Inline pages are React apps, so each is drawn headless and goes into the export as an image. */
async function renderPageImages({
	chatId,
	projectId,
	messages,
}: ChatDownloadInput): Promise<ReadonlyMap<string, string>> {
	if (!projectId) {
		return new Map();
	}
	const pages = messages.flatMap((message) => message.parts).filter(isShownPage);
	const images = await Promise.all(
		pages.map(async ({ toolCallId, output }) => {
			const image = await renderPageImage({ id: chatId, projectId }, output).catch(() => null);
			return image ? [[toolCallId, `data:image/png;base64,${image.toString('base64')}`] as const] : [];
		}),
	);
	return new Map(images.flat());
}

type ShownPagePart = UIToolPart<'page_render'> & { output: Required<Pick<pageRender.Output, 'app' | 'code'>> };

function isShownPage(part: UIMessagePart): part is ShownPagePart {
	return (
		part.type === 'tool-page_render' &&
		part.state === 'output-available' &&
		Boolean(part.output?.app && part.output.code)
	);
}
