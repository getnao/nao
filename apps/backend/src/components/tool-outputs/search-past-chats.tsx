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
					<ListItem key={chat.chat_id}>{formatChat(chat)}</ListItem>
				))}
			</TitledList>
		</Block>
	);
};

const formatChat = (chat: searchPastChats.Chat) => {
	const author = chat.is_own ? 'the user' : chat.author;
	const question = chat.first_question ? ` First question: "${chat.first_question.replace(/\s+/g, ' ')}".` : '';
	return `"${chat.title}" (chat_id: ${chat.chat_id}), by ${author}, last active ${chat.updated_at.slice(0, 10)}.${question} Link: ${chat.url}`;
};
