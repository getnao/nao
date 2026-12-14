import { pageRender } from '@nao/shared/tools';

import { findPreviewedPage } from '../../services/inline-page';
import { createTool } from '../../utils/tools';

export default createTool<pageRender.Input, pageRender.Output>({
	description: [
		'Show a page built with page_preview in the conversation.',
		'It is not saved: the user can expand it into the side panel or save it as a story.',
		'Your reply gives the takeaways; do not repeat the numbers the page shows.',
	].join(' '),
	inputSchema: pageRender.InputSchema,
	outputSchema: pageRender.OutputSchema,

	execute: async ({ preview_id }, context) => {
		const page = findPreviewedPage(context.chatId, preview_id);
		return page
			? { _version: '1', errors: [], app: page.app, code: page.code }
			: {
					_version: '1',
					errors: [`No page "${preview_id}" was previewed in this conversation. Run page_preview first.`],
				};
	},

	toModelOutput: ({ output }) => ({
		type: 'text',
		value: output.errors.length > 0 ? output.errors.join('\n') : 'The page is shown to the user.',
	}),
});
