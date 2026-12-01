import { pluralize } from '@nao/shared';
import type { searchPastChats } from '@nao/shared/tools';

import { Block, ListItem, TitledList } from '../../lib/markdown';

export const SearchPastChatsOutput = ({ output }: { output: searchPastChats.Output }) => {
	if (output.chats.length === 0) {
		return <Block>No past chat matches. Try other keywords or a synonym.</Block>;
	}

	return (
		<Block>
			<TitledList title={`${pluralize('Chat', output.chats.length)} (${output.chats.length}), newest first`}>
				{output.chats.map((chat) => (
					<ListItem key={chat.chat_id}>
						"{chat.title}" (chat_id: {chat.chat_id}), by {chat.author}, last active{' '}
						{chat.updated_at.slice(0, 10)}. Link: {chat.url}
					</ListItem>
				))}
			</TitledList>
		</Block>
	);
};
