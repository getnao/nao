import { formatLocaleText } from '@/contexts/locale.provider';
import { useState } from 'react';
import type { ComponentType, CSSProperties } from 'react';

import { Button } from '@/components/ui/button';
import { SettingsCard } from '@/components/ui/settings-card';
import { cn } from '@/lib/utils';
import { useLocale } from '@/contexts/locale.provider';

interface ImportProviderCardProps {
	providerLabel: string;
	icon: ComponentType<{ className?: string }>;
	connectHref: string;
	connectTarget?: string;
	resourceNounSingular: string;
	resourceNounPlural: string;
	connected: boolean;
	compact?: boolean;
	className?: string;
	pickerDialogStyle?: CSSProperties;
	Picker: ComponentType<{
		open: boolean;
		onOpenChange: (open: boolean) => void;
		onImported?: (project: ImportedProject) => void;
		dialogStyle?: CSSProperties;
	}>;
	onImported?: (project: ImportedProject) => void;
}

export type ImportedProject = {
	projectId: string;
	projectName: string;
	status: 'created' | 'updated';
	missingEnvVars: string[];
	missingDatabase: boolean;
	canEditEnvVars: boolean;
};

/**
 * Card for importing a project from a git provider (GitHub, GitLab, ...), including the
 * repo/project picker dialog. Kept provider-agnostic so this flow can't drift between providers.
 */
export function ImportProviderCard({
	providerLabel,
	icon: Icon,
	connectHref,
	connectTarget,
	resourceNounSingular,
	resourceNounPlural,
	connected,
	compact = false,
	className,
	pickerDialogStyle,
	Picker,
	onImported,
}: ImportProviderCardProps) {
	const { t: translateSettingsTemplate } = useLocale();
	const { t } = useLocale();
	const [pickerOpen, setPickerOpen] = useState(false);
	const picker = (
		<Picker
			open={pickerOpen}
			onOpenChange={setPickerOpen}
			onImported={onImported}
			dialogStyle={pickerDialogStyle}
		/>
	);

	if (compact) {
		return (
			<>
				<div
					className={cn(
						'flex flex-col gap-3 rounded-xl border border-border bg-background p-4 sm:flex-row sm:items-center',
						className,
					)}
				>
					<div className='flex min-w-0 flex-1 items-center gap-3'>
						<div className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-violet/10 text-violet'>
							<Icon className='size-4' />
						</div>
						<div className='min-w-0'>
							<p className='font-medium text-foreground'>
								{connected ? t(`Choose a ${resourceNounSingular}`) : t('Add an existing project')}
							</p>
							<p className='text-xs text-muted-foreground'>
								{connected
									? t('Import it as your nao project.')
									: t(`Connect ${providerLabel} and choose a ${resourceNounSingular}.`)}
							</p>
						</div>
					</div>
					{connected ? (
						<Button size='sm' onClick={() => setPickerOpen(true)}>
							{t('Browse')}
						</Button>
					) : (
						<Button size='sm' asChild>
							<a href={connectHref} target={connectTarget}>
								{t('Connect')}
							</a>
						</Button>
					)}
				</div>
				{picker}
			</>
		);
	}

	return (
		<>
			<SettingsCard
				title={t(formatLocaleText(translateSettingsTemplate, "Import from {0}", [providerLabel]))}
				description={
					connected
						? t(formatLocaleText(translateSettingsTemplate, "Select a {0} to import as a nao project.", [resourceNounSingular]))
						: t(formatLocaleText(translateSettingsTemplate, "Connect your {0} account to browse and import {1}.", [providerLabel, resourceNounPlural]))
				}
				icon={<Icon className='size-4' />}
				className={className}
			>
				{connected ? (
					<div className='flex items-center justify-between'>
						<p className='text-sm text-muted-foreground'>
							{t(`Browse your ${resourceNounPlural} and import one as a project.`)}
						</p>
						<Button variant='secondary' size='sm' onClick={() => setPickerOpen(true)}>
							<Icon className='size-3.5' />
							{t(`Browse ${resourceNounPlural}`)}
						</Button>
					</div>
				) : (
					<div className='flex items-center justify-between'>
						<p className='text-sm text-muted-foreground'>{t(`${providerLabel} is not connected yet.`)}</p>
						<Button variant='secondary' size='sm' asChild>
							<a href={connectHref} target={connectTarget}>
								<Icon className='size-3.5' />
								{t(`Connect ${providerLabel}`)}
							</a>
						</Button>
					</div>
				)}
			</SettingsCard>
			{picker}
		</>
	);
}
