import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { EllipsisVertical, Pencil, StarIcon, StarOffIcon, TrashIcon, Upload } from 'lucide-react';
import { useState } from 'react';
import { ShareDialog } from './share-dialog';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { InputEdit } from './ui/input-edit';
import { Link } from './ui/link';
import { Spinner } from './ui/spinner';
import type { ComponentProps } from 'react';

import type { GroupedChatItem } from '@nao/shared/types';
import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { Button } from '@/components/ui/button';
import { getOnboardingChatIdStorage } from '@/hooks/use-agent';
import { useChatActivity } from '@/hooks/use-chat-activity';
import { useTimeAgo } from '@/hooks/use-time-ago';
import { useToggleStarred } from '@/hooks/use-toggle-starred';
import { useSession } from '@/lib/auth-client';
import { allowConversationFeedbackNavigationAfterDeletion } from '@/lib/conversation-feedback-navigation';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

export interface Props extends Omit<ComponentProps<'div'>, 'children'> {
	chat: GroupedChatItem;
	needsAttention?: boolean;
	resumeOnboarding?: boolean;
}

export function ChatListItem({ chat, needsAttention = false, resumeOnboarding = false }: Props) {
	const { t } = useLocale();
	const navigate = useNavigate();
	const { data: session } = useSession();
	const timeAgo = useTimeAgo(chat.updatedAt);
	const activity = useChatActivity(chat.id);
	const toggleStarred = useToggleStarred();
	const [title, setTitle] = useState(chat.title);
	const [isRenaming, setIsRenaming] = useState(false);
	const [isShareDialogOpen, setIsShareDialogOpen] = useState(false);

	const deleteChat = useMutation(
		trpc.chat.delete.mutationOptions({
			onSuccess: (_data, vars, _res, ctx) => {
				if (chat.isOnboarding && session?.user.id) {
					const storage = getOnboardingChatIdStorage(session.user.id);
					if (storage.get() === vars.chatId) {
						storage.set(null);
					}
				}
				allowConversationFeedbackNavigationAfterDeletion(vars.chatId);
				navigate({ to: '/' });
				ctx.client.invalidateQueries({ queryKey: [['chat', 'listGrouped']] });
			},
		}),
	);

	const renameChat = useMutation(
		trpc.chat.rename.mutationOptions({
			onSuccess: (_data, vars, _res, ctx) => {
				ctx.client.setQueryData(trpc.chat.get.queryKey({ chatId: vars.chatId }), (prev) => {
					if (!prev) {
						return prev;
					}
					return { ...prev, title: vars.title };
				});
				ctx.client.invalidateQueries({ queryKey: [['chat', 'listGrouped']] });
			},
			onSettled: () => {
				setIsRenaming(false);
			},
		}),
	);

	const handleTitleRenameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		setTitle(e.target.value);
	};

	const handleTitleRenameSubmit = async () => {
		if (title.trim() && title !== chat.title) {
			await renameChat.mutateAsync({ chatId: chat.id, title: title.trim() });
		} else {
			setIsRenaming(false);
		}
	};

	const handleTitleRenameEscape = () => {
		setTitle(chat.title);
		setIsRenaming(false);
	};

	const handleRenameSelect = () => {
		setIsRenaming(!isRenaming);
	};

	const handleDeleteSelect = () => {
		deleteChat.mutate({ chatId: chat.id });
	};

	const handleStarSelect = () => {
		toggleStarred.mutate({ chatId: chat.id, isStarred: !chat.isStarred });
	};

	const handleDoubleClick = () => {
		if (!chat.isOnboarding) {
			setIsRenaming(true);
		}
	};

	return (
		<>
			<Link
				params={{ chatId: chat.id }}
				to={`/$chatId`}
				className={cn(
					'group relative w-full rounded-md px-2 py-2 transition-[background-color,padding,opacity] min-w-0 flex-1 flex gap-2 items-center',
					!isRenaming && 'hover:pr-9 has-data-[state=open]:pr-9',
				)}
				inactiveProps={{
					className: 'text-sidebar-foreground hover:bg-sidebar-accent opacity-75',
				}}
				activeProps={{
					className: 'text-foreground bg-sidebar-accent font-medium',
				}}
				onClick={(event) => {
					const isUnmodifiedPrimaryClick =
						event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

					if (resumeOnboarding && isUnmodifiedPrimaryClick) {
						event.preventDefault();
						navigate({ to: '/onboarding', search: { chatId: chat.id } });
					}
				}}
				onDoubleClick={handleDoubleClick}
			>
				{isRenaming ? (
					<InputEdit
						value={title}
						onChange={handleTitleRenameChange}
						onSubmit={handleTitleRenameSubmit}
						onEscape={handleTitleRenameEscape}
						disabled={renameChat.isPending}
					/>
				) : (
					<>
						{activity.unread && <span className='size-1.5 shrink-0 rounded-full bg-primary' />}
						<div className='truncate text-sm mr-auto'>
							{chat.isOnboarding ? t('Project setup') : chat.title}
						</div>
						{needsAttention ? (
							<div className='whitespace-nowrap text-xs font-medium text-violet'>
								<LocalizedText text='Almost there!' />
							</div>
						) : activity.running ? (
							<Spinner className='size-3.5 shrink-0' />
						) : (
							<div className='text-xs text-muted-foreground whitespace-nowrap'>
								{timeAgo.humanReadable}
							</div>
						)}

						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									variant='ghost'
									size='icon-xs'
									className='absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100'
									onClick={(event) => event.stopPropagation()}
								>
									<EllipsisVertical />
								</Button>
							</DropdownMenuTrigger>

							<DropdownMenuContent className='w-auto min-w-0' onClick={(e) => e.stopPropagation()}>
								<DropdownMenuGroup>
									<DropdownMenuItem onSelect={handleStarSelect}>
										{chat.isStarred ? <StarOffIcon /> : <StarIcon />}
										{t(chat.isStarred ? 'Unstar' : 'Star')}
									</DropdownMenuItem>
									{!chat.isOnboarding && (
										<DropdownMenuItem onSelect={handleRenameSelect}>
											<Pencil />
											{t('Rename')}
										</DropdownMenuItem>
									)}
									<DropdownMenuItem onSelect={() => setIsShareDialogOpen(true)}>
										<Upload />
										{t('Share')}
									</DropdownMenuItem>
									<DropdownMenuItem variant='destructive' onSelect={handleDeleteSelect}>
										<TrashIcon />
										{t('Delete')}
									</DropdownMenuItem>
								</DropdownMenuGroup>
							</DropdownMenuContent>
						</DropdownMenu>
					</>
				)}
			</Link>

			{isShareDialogOpen && (
				<ShareDialog
					open={isShareDialogOpen}
					onOpenChange={setIsShareDialogOpen}
					target={{ kind: 'chat', chatId: chat.id }}
				/>
			)}
		</>
	);
}
