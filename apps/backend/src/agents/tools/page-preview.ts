import type { ToolResultOutput } from '@ai-sdk/provider-utils';
import { pagePreview, pageRender } from '@nao/shared/tools';
import { type LlmProviderKind, providerKind } from '@nao/shared/types';

import { previewInlinePage, readPreviewScreenshot } from '../../services/inline-page';
import type { ToolContext } from '../../types/tools';
import { createTool } from '../../utils/tools';
import { storyKitSkill } from '../skills/story-kit.skill';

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
const IMAGE_READING_MODELS = /claude|gpt-[4-9]|gemini|^o[13](-pro)?$|^o4-mini/i;

export default createTool<pagePreview.Input, pagePreview.Output>({
	description: [
		'Build an inline page and check it before showing it with page_render.',
		`An inline page is the app.jsx of a custom story, written with @nao/story-kit blocks (load the ${storyKitSkill.name} skill first), shown in the conversation instead of saved as a story.`,
		'It reads the queries this chat already ran, by query id.',
		'Returns a preview_id, the build and runtime errors, the content height and, when you can read images, a screenshot.',
		'The user does not see the preview: fix every error and preview again before page_render.',
		'The page sits in the conversation, as wide as your reply and as tall as its content: no BrandHeader or page title (page_render shows the title),',
		'no outer padding, max-width or full-height layout (100vh, height: 100%).',
		`Each query gives the page at most ${pageRender.MAX_INLINE_PAGE_ROWS} rows, so aggregate in SQL.`,
		'Story filters, saved state, SQL written in the page, models and images only work in a story.',
	].join(' '),
	inputSchema: pagePreview.InputSchema,
	outputSchema: pagePreview.OutputSchema,

	execute: ({ code }, context) => previewInlinePage(code, context, { withScreenshot: readsToolImages(context) }),

	toModelOutput: ({ output }) => toModelOutput(output),
});

function toModelOutput(output: pagePreview.Output): ToolResultOutput {
	const report = [
		...(output.preview_id ? [`preview_id: ${output.preview_id}`] : []),
		output.errors.length > 0 ? `Errors:\n${output.errors.join('\n')}` : 'No errors.',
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
