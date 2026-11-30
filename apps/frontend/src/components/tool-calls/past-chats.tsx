import { Link } from '@tanstack/react-router';
import { MessageSquare } from 'lucide-react';
import { ToolCallWrapper } from './tool-call-wrapper';
import type { ReactNode } from 'react';
import type { ToolCallComponentProps } from '.';
import { useToolCallContext } from '@/contexts/tool-call';

export const SearchPastChatsToolCall = ({
	toolPart: { input, output },
}: ToolCallComponentProps<'search_past_chats'>) => {
	const { isSettled } = useToolCallContext();
	const query = input?.query?.trim();
	const target = query ? (
		<>
			past chats for <code className='text-xs bg-background/50 px-1 py-0.5 rounded'>{query}</code>
		</>
	) : (
		'recent chats'
	);

	if (!isSettled) {
		return <ToolCallWrapper title={<>Searching {target}</>} />;
	}

	const chats = output?.chats ?? [];
	return (
		<ToolCallWrapper
			title={<>Searched {target}</>}
			badge={`(${chats.length} ${chats.length === 1 ? 'chat' : 'chats'})`}
		>
			<div className='flex flex-col gap-0.5 py-1 overflow-auto max-h-80'>
				{chats.map((chat) => (
					<PastChatLink
						key={chat.chat_id}
						chat={chat}
						className='flex items-center gap-2 px-2 py-1 hover:bg-background/50 rounded text-sm'
					>
						<MessageSquare size={14} className='text-foreground/50 shrink-0' />
						<span className='flex-1 min-w-0 truncate'>{chat.title}</span>
						<span className='text-xs text-foreground/40 shrink-0'>{chat.author}</span>
					</PastChatLink>
				))}
				{chats.length === 0 && <div className='p-4 text-center text-foreground/50 text-sm'>No chats found</div>}
			</div>
		</ToolCallWrapper>
	);
};

export const ReadPastChatToolCall = ({ toolPart: { output } }: ToolCallComponentProps<'read_past_chat'>) => {
	const { isSettled } = useToolCallContext();
	if (!isSettled || !output) {
		return <ToolCallWrapper title={isSettled ? 'Read a past chat' : 'Reading a past chat'} />;
	}

	const queryCount = output.messages.reduce((count, message) => count + message.queries.length, 0);
	return (
		<ToolCallWrapper
			title={
				<>
					Read <span className='font-medium'>{output.title}</span> by {output.author}
				</>
			}
			badge={queryCount > 0 && `(${queryCount} ${queryCount === 1 ? 'query' : 'queries'})`}
		>
			<div className='flex flex-col gap-1 p-3 text-xs'>
				<PastChatLink chat={output} className='underline underline-offset-2 hover:text-foreground'>
					Open the chat
				</PastChatLink>
				{output.answers_hidden && (
					<span className='text-foreground/50'>
						Answers written for someone else were left out because your data access is restricted. Only the
						questions and queries of those turns were used.
					</span>
				)}
			</div>
		</ToolCallWrapper>
	);
};

/** The user's own chat opens directly, someone else's through the share that gives the user access. */
const PastChatLink = ({
	chat,
	className,
	children,
}: {
	chat: { chat_id: string; share_id: string | null };
	className?: string;
	children: ReactNode;
}) => {
	if (chat.share_id) {
		return (
			<Link to='/shared-chat/$shareId' params={{ shareId: chat.share_id }} className={className}>
				{children}
			</Link>
		);
	}
	return (
		<Link to='/$chatId' params={{ chatId: chat.chat_id }} className={className}>
			{children}
		</Link>
	);
};
