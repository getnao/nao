import { formatLocaleText } from '@/contexts/locale.provider';
import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { normalizeReadableSource, READABLE_SOURCE_FORMAT_MESSAGE } from '@nao/shared/readable-source';

import { Button } from '@/components/ui/button';
import { Empty } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { SettingsCard } from '@/components/ui/settings-card';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

interface SettingsReadableSourcesProps {
	isAdmin: boolean;
}

export function SettingsReadableSources({ isAdmin }: SettingsReadableSourcesProps) {
	const { t: translateSettingsTemplate } = useLocale();
	const { t } = useLocale();
	const queryClient = useQueryClient();
	const agentSettings = useQuery(trpc.project.getAgentSettings.queryOptions());
	const updateAgentSettings = useMutation(
		trpc.project.updateAgentSettings.mutationOptions({
			onSuccess: () => {
				queryClient.invalidateQueries({ queryKey: trpc.project.getAgentSettings.queryOptions().queryKey });
			},
		}),
	);
	const [isAdding, setIsAdding] = useState(false);
	const [draft, setDraft] = useState('');
	const [draftError, setDraftError] = useState<string | null>(null);

	const sources = agentSettings.data?.readableSources ?? [];
	const error = draftError ?? updateAgentSettings.error?.message;

	const save = (readableSources: string[]) => {
		updateAgentSettings.mutate({ readableSources });
	};

	const closeDraft = () => {
		setIsAdding(false);
		setDraft('');
		setDraftError(null);
	};

	const addDraft = () => {
		const source = normalizeReadableSource(draft);
		if (!source) {
			setDraftError(READABLE_SOURCE_FORMAT_MESSAGE);
			return;
		}
		closeDraft();
		if (!sources.includes(source)) {
			save([...sources, source]);
		}
	};

	return (
		<SettingsCard
			title={t("Readable sources")}
			description={t("Sources nao can read, used for now to show images in custom stories. nao reads gs:// and s3:// links with its own cloud credentials and fetches https:// files itself, so viewers never need access to the bucket. Anyone who can open a story, including through a share link, can see any image under these sources.")}
			action={
				isAdmin && (
					<Button
						variant='secondary'
						size='sm'
						onClick={() => setIsAdding(true)}
						disabled={isAdding || !agentSettings.data}
					>
						<Plus className='size-4' /><LocalizedText text={"Add"} /></Button>
				)
			}
		>
			<div className='flex flex-col gap-4'>
				{isAdding && (
					<div className='flex flex-col gap-2'>
						<Input
							autoFocus
							value={draft}
							onChange={(e) => {
								setDraft(e.target.value);
								setDraftError(null);
							}}
							onKeyDown={(e) => {
								if (e.key === 'Enter') {
									e.preventDefault();
									addDraft();
								}
								if (e.key === 'Escape') {
									closeDraft();
								}
							}}
							placeholder={t("gs://bucket/folder or https://cdn.example.com")}
							className='font-mono'
							disabled={updateAgentSettings.isPending}
						/>
						<div className='flex justify-end gap-2'>
							<Button variant='ghost' size='sm' onClick={closeDraft}><LocalizedText text={"Cancel"} /></Button>
							<Button
								size='sm'
								onClick={addDraft}
								disabled={!draft.trim() || updateAgentSettings.isPending}
							><LocalizedText text={"Add source"} /></Button>
						</div>
					</div>
				)}
				{error && <p className='text-sm text-destructive'>{error}</p>}

				<div className='flex flex-wrap gap-2'>
					{sources.length === 0 && !isAdding && (
						<Empty className='w-full'>
							{isAdmin
								? <LocalizedText text={"No readable sources yet: stories cannot show any image."} />
								: <LocalizedText text={"No readable sources yet. Contact your admin to add some."} />}
						</Empty>
					)}
					{sources.map((source) => (
						<span
							key={source}
							className={cn(
								'flex items-center gap-1.5 rounded-full border border-border bg-muted/40 py-1 pl-3 font-mono text-sm',
								isAdmin ? 'pr-1.5' : 'pr-3',
							)}
						>
							{source}
							{isAdmin && (
								<button
									type='button'
									onClick={() => save(sources.filter((entry) => entry !== source))}
									disabled={updateAgentSettings.isPending}
									className='rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50'
									aria-label={formatLocaleText(translateSettingsTemplate, "Remove {0}", [source])}
								>
									<X className='size-3.5' />
								</button>
							)}
						</span>
					))}
				</div>
			</div>
		</SettingsCard>
	);
}
