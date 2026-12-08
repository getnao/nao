import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import type { ImportedProject } from '@/components/settings/import-provider-card';
import type { CSSProperties } from 'react';
import GithubIcon from '@/components/icons/github-icon.svg';

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { GithubRepoList } from '@/components/settings/github-repo-list';
import { setActiveProjectId } from '@/lib/active-project';
import { trpc } from '@/main';
import { useLocale } from '@/contexts/locale.provider';

interface GitHubRepoPickerProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onImported?: (project: ImportedProject) => void;
	dialogStyle?: CSSProperties;
}

export function GitHubRepoPicker({ open, onOpenChange, onImported, dialogStyle }: GitHubRepoPickerProps) {
	const { t } = useLocale();
	const queryClient = useQueryClient();
	const [selected, setSelected] = useState<string | null>(null);
	const [repoToReplace, setRepoToReplace] = useState<{ repoFullName: string; projectName: string } | null>(null);

	const projects = useQuery({
		...trpc.organization.getProjects.queryOptions(),
		enabled: open,
	});

	const createProject = useMutation(
		trpc.github.createProjectFromRepo.mutationOptions({
			onSuccess: (data) => {
				setActiveProjectId(data.projectId);
				queryClient.invalidateQueries({ queryKey: trpc.project.getCurrent.queryKey() });
				queryClient.invalidateQueries({ queryKey: trpc.project.isCurrentSetupComplete.queryKey() });
				queryClient.invalidateQueries({ queryKey: trpc.project.getEnvVars.queryKey() });
				queryClient.invalidateQueries({ queryKey: trpc.project.getMissingEnvVars.queryKey() });
				queryClient.invalidateQueries({ queryKey: trpc.organization.getProjects.queryKey() });
				queryClient.invalidateQueries({ queryKey: trpc.github.getProjectGitInfo.queryKey() });
				queryClient.invalidateQueries({ queryKey: trpc.userGroup.effectiveAccess.queryKey() });
				onImported?.(data);
				onOpenChange(false);
				setRepoToReplace(null);
				setSelected(null);
			},
		}),
	);

	const handleSelectRepo = (repoFullName: string) => {
		createProject.reset();
		setSelected(repoFullName === selected ? null : repoFullName);
	};

	const handleImport = () => {
		if (!selected) {
			return;
		}
		const existingProject = getExistingProjectForRepo(selected, projects.data);
		const conflictProjectName = createProject.error?.data?.conflictingProjectName;
		const projectNameToReplace = existingProject?.name ?? conflictProjectName;
		if (projectNameToReplace) {
			setRepoToReplace({ repoFullName: selected, projectName: projectNameToReplace });
			return;
		}
		createProject.mutate({ repoFullName: selected });
	};

	const handleConfirmReplace = () => {
		if (!repoToReplace) {
			return;
		}
		createProject.mutate({
			repoFullName: repoToReplace.repoFullName,
			projectName: repoToReplace.projectName,
			replaceExisting: true,
		});
	};

	const selectedExistingProject = selected ? getExistingProjectForRepo(selected, projects.data) : null;
	const selectedConflictProjectName = selected ? createProject.error?.data?.conflictingProjectName : null;
	const selectedReplacementProjectName = selectedExistingProject?.name ?? selectedConflictProjectName;
	const isImportDisabled = !selected || createProject.isPending || (projects.isLoading && !projects.data);

	const handleOpenChange = (nextOpen: boolean) => {
		onOpenChange(nextOpen);
		if (!nextOpen) {
			setSelected(null);
			setRepoToReplace(null);
			createProject.reset();
		}
	};

	return (
		<>
			<Dialog open={open} onOpenChange={handleOpenChange}>
				<DialogContent className='sm:max-w-lg' style={dialogStyle}>
					<DialogHeader>
						<DialogTitle className='flex items-center gap-2'>
							<GithubIcon className='size-5' />
							{t('Import from GitHub')}
						</DialogTitle>
						<DialogDescription>{t('Select a repository to import as a nao project.')}</DialogDescription>
					</DialogHeader>

					<GithubRepoList
						selected={selected}
						onSelect={handleSelectRepo}
						onSearchChange={() => createProject.reset()}
						renderRepoMeta={(repo) => {
							const existingProject = getExistingProjectForRepo(repo.full_name, projects.data);
							if (!existingProject) {
								return null;
							}
							return (
								<div className='text-xs text-amber-600 dark:text-amber-400 mt-1'>
									{t('Will replace existing project "{projectName}".').replace('{projectName}', existingProject.name)}
								</div>
							);
						}}
					/>

					{createProject.error && <p className='text-sm text-destructive'>{t(createProject.error.message)}</p>}

					<DialogFooter>
						<Button variant='outline' onClick={() => handleOpenChange(false)}>
							{t('Cancel')}
						</Button>
						<Button onClick={handleImport} disabled={isImportDisabled}>
							{createProject.isPending && <Loader2 className='size-4 animate-spin' />}
							{t(selectedReplacementProjectName ? 'Replace project' : 'Import repository')}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<AlertDialog open={!!repoToReplace} onOpenChange={(nextOpen) => !nextOpen && setRepoToReplace(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{t('Replace existing project?')}</AlertDialogTitle>
						<AlertDialogDescription>
							{t('This will replace the files for "{projectName}" with the selected GitHub repository. Existing chats, members, and settings stay attached to the project.').replace('{projectName}', repoToReplace?.projectName ?? '')}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={createProject.isPending}>{t('Cancel')}</AlertDialogCancel>
						<AlertDialogAction
							variant='destructive'
							onClick={handleConfirmReplace}
							disabled={createProject.isPending}
						>
							{t('Replace project')}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

function getExistingProjectForRepo(
	repoFullName: string,
	projects: { name: string }[] | undefined,
): { name: string } | undefined {
	const projectName = repoFullName.split('/').pop();
	return projects?.find((project) => project.name === projectName);
}
