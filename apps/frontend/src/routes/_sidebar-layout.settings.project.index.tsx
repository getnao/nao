import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';

import { EditableProjectName } from '@/components/settings/editable-project-name';
import { DatabaseConnectionsSection } from '@/components/settings/database-connections-section';
import { EnvVarsSection } from '@/components/settings/env-vars-section';
import { ProjectIdentifier } from '@/components/settings/project-identifier';
import { WarehouseCredentialsSection } from '@/components/settings/warehouse-credentials-section';
import { SettingsCard } from '@/components/ui/settings-card';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/hooks/use-permissions';
import { useLocale } from '@/contexts/locale.provider';
import { trpc } from '@/main';

export const Route = createFileRoute('/_sidebar-layout/settings/project/')({
	staticData: {
		title: 'Project Settings',
	},
	component: ProjectSettingsPage,
});

function ProjectSettingsPage() {
	const { t } = useLocale();
	const project = useQuery(trpc.project.getCurrent.queryOptions());
	const { isAdmin } = usePermissions();

	return (
		<>
			<SettingsCard title={t('Information')}>
				{project.isLoading ? (
					<>
						<DetailRow label={t('Name')} value={<Skeleton className='h-4 w-40' />} />
						<DetailRow label={t('Path')} value={<Skeleton className='h-3 w-96 max-w-full' />} />
						<DetailRow label={t('Project ID')} value={<Skeleton className='h-3 w-72 max-w-full' />} />
					</>
				) : project.data ? (
					<>
						<DetailRow
							label={t('Name')}
							value={
								<EditableProjectName
									key={project.data.id}
									projectId={project.data.id}
									name={project.data.name}
									canEdit={isAdmin}
								/>
							}
						/>
						{project.data.path && (
							<DetailRow
								label={t('Path')}
								value={<code className='font-mono text-xs'>{project.data.path}</code>}
							/>
						)}
						<DetailRow label={t('Project ID')} value={<ProjectIdentifier projectId={project.data.id} />} />
					</>
				) : null}
			</SettingsCard>

			<DatabaseConnectionsSection isAdmin={isAdmin} />
			<WarehouseCredentialsSection isAdmin={isAdmin} />
			<EnvVarsSection isAdmin={isAdmin} />
		</>
	);
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
	const { t } = useLocale();
	return (
		<div className='flex items-center justify-between gap-4 py-1'>
			<span className='text-sm text-muted-foreground shrink-0'>{t(label)}</span>
			<div className='text-sm text-foreground text-right min-w-0 break-all'>{value}</div>
		</div>
	);
}
