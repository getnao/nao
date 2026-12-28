import type { ToolResultOutput } from '@ai-sdk/provider-utils';
import { pagePreview, pageRender } from '@nao/shared/tools';
import { type LlmProviderKind, providerKind } from '@nao/shared/types';

import { previewInlinePage, readPreviewScreenshot } from '../../services/inline-page';
import type { ToolContext } from '../../types/tools';
import { createTool } from '../../utils/tools';
import { inlinePageSkill } from '../skills/inline-page.skill';

/** SDKs that pass an image in a tool result to the model; the others would send it as base64 text. */
const IMAGE_TOOL_RESULT_PROVIDERS: LlmProviderKind[] = [
	'anthropic',
	'openai',
	'nao',
	'azure',
	'google',
	'vertex',
	'bedrock',
];
const NO_ERRORS =
	'No errors. Check the page against the skill, fix what is off, then call page_render directly: no message to the user first.';
const IMAGE_READING_MODELS = /claude|gpt-[4-9]|gemini|^o[13](-pro)?$|^o4-mini/i;

export default createTool<pagePreview.Input, pagePreview.Output>({
	description: [
		'Build an inline page and check it before showing it with page_render.',
		`An inline page is one app.jsx written with @nao/story-kit blocks: load the ${inlinePageSkill.name} skill first, it says how the page must look and behave.`,
		'It reads the queries this chat already ran, by query id.',
		'Returns a preview_id, the build and runtime errors, the content height and, when you can read images, a screenshot.',
		'The user sees neither the preview nor what you think of it: fix every error and preview again, then call page_render without writing anything in between.',
		`Each query gives the page at most ${pageRender.MAX_INLINE_PAGE_ROWS} rows, so aggregate in SQL.`,
	].join(' '),
	inputSchema: pagePreview.InputSchema,
	outputSchema: pagePreview.OutputSchema,

	execute: ({ code }, context) => previewInlinePage(code, context, { withScreenshot: readsToolImages(context) }),

	toModelOutput: ({ output }) => toModelOutput(output),
});

function toModelOutput(output: pagePreview.Output): ToolResultOutput {
	const report = [
		...(output.preview_id ? [`preview_id: ${output.preview_id}`] : []),
		output.errors.length > 0 ? `Errors:\n${output.errors.join('\n')}` : NO_ERRORS,
		...(output.content_height ? [`Content height: ${output.content_height}px.`] : []),
		...(output.preview_unavailable ? [output.preview_unavailable] : []),
	].join('\n');
	const screenshot = output.preview_id ? readPreviewScreenshot(output.preview_id) : undefined;
	if (!screenshot) {
		return { type: 'text', value: report };
	}
	return {
		type: 'content',
		value: [
			{ type: 'text', text: report },
			{ type: 'image-data', data: screenshot, mediaType: 'image/jpeg' },
		],
	};
}

/** No screenshot is taken for a model that cannot read it from a tool result. */
function readsToolImages(context: ToolContext): boolean {
	const model = context.modelSelection;
	return Boolean(
		model &&
		IMAGE_TOOL_RESULT_PROVIDERS.includes(providerKind(model.provider)) &&
		IMAGE_READING_MODELS.test(model.modelId),
	);
}
