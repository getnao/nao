import { pageRender } from '@nao/shared/tools';

import { findPreviewedPage } from '../../services/inline-page';
import { createTool } from '../../utils/tools';

export default createTool<pageRender.Input, pageRender.Output>({
	description: [
		'Show a page built with page_preview in the conversation.',
		'It is not saved: the user can expand it into the side panel or save it as a story.',
		'Call it right after page_preview, without writing anything in between.',
		'Then reply with the takeaway in a sentence or two and any caveat: do not announce the page, describe it or repeat its numbers.',
	].join(' '),
	inputSchema: pageRender.InputSchema,
	outputSchema: pageRender.OutputSchema,

	execute: async ({ preview_id }, context) => {
		const page = findPreviewedPage(context.chatId, preview_id);
		return page
			? { _version: '1', errors: [], ...page }
			: {
					_version: '1',
					errors: [`No page "${preview_id}" was previewed in this conversation. Run page_preview first.`],
				};
	},

	toModelOutput: ({ output }) => ({
		type: 'text',
		value: describeShownPage(output),
	}),
});

function describeShownPage({ errors, revision, code }: pageRender.Output): string {
	if (errors.length > 0) {
		return errors.join('\n');
	}
	return revision
		? `The page is shown to the user, who then edited it. Start from its current app.jsx to change it again:\n${code}`
		: 'The page is shown to the user.';
}
