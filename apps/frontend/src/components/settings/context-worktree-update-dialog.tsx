import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useLocale } from '@/contexts/locale.provider';

export const DIRTY_WORKTREE_CONFLICT_MESSAGE = 'Commit or discard changes before switching branches.';

interface ContextWorktreeUpdateDialogProps {
	open: boolean;
	branch: string;
	isPending: boolean;
	isBlocked?: boolean;
	error?: string;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void | Promise<void>;
	onBlockedAction?: () => void | Promise<void>;
}

export function ContextWorktreeUpdateDialog({
	open,
	branch,
	isPending,
	isBlocked = false,
	error,
	onOpenChange,
	onConfirm,
	onBlockedAction,
}: ContextWorktreeUpdateDialogProps) {
	const { t } = useLocale();
	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen && isPending) {
			return;
		}
		onOpenChange(nextOpen);
	};

	const handleBlockedAction = async () => {
		onOpenChange(false);
		await onBlockedAction?.();
	};

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{t('Update File Explorer?')}</DialogTitle>
				</DialogHeader>
				<DialogDescription className='text-sm text-muted-foreground'>
					{t('This will switch File Explorer to {branch} and load the latest live context. Your branches and commits stay unchanged.').replace('{branch}', branch)}
				</DialogDescription>
				{isBlocked ? (
					<p className='text-sm font-semibold text-muted-foreground'>
						{t('File Explorer has uncommitted changes. Commit or discard them before updating.')}
					</p>
				) : (
					error && <p className='text-red-500 text-center text-sm'>{error}</p>
				)}
				<div className='flex justify-end gap-2'>
					{isBlocked ? (
						<Button
							variant='primary-gradient'
							className='rounded-full'
							onClick={() => void handleBlockedAction()}
						>
							{t('Finish your changes')}
						</Button>
					) : (
						<>
							<Button
								variant='outline'
								className='rounded-full border'
								disabled={isPending}
								onClick={() => handleOpenChange(false)}
							>
								{t('Cancel')}
							</Button>
							<Button
								variant='primary-gradient'
								className='rounded-full'
								disabled={isPending}
								isLoading={isPending}
								onClick={onConfirm}
							>
								{t('Update File Explorer')}
							</Button>
						</>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}

export function isDirtyWorktreeConflict(error: unknown): boolean {
	return error instanceof Error && error.message === DIRTY_WORKTREE_CONFLICT_MESSAGE;
}
