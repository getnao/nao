import type { displayHtml } from '@nao/shared/tools';

import { Block } from '../../lib/markdown';

export function DisplayHtmlOutput({ output }: { output: displayHtml.Output }) {
	if (output.error) {
		return <Block>Could not display the asset: {output.error}</Block>;
	}
	return (
		<Block>
			The asset is displayed in the chat. To change it, call display_html again with its whole new source.
		</Block>
	);
}
