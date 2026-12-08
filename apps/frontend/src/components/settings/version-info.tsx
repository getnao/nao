import { useQuery } from '@tanstack/react-query';
import { trpc } from '@/main';
import { useLocale } from '@/contexts/locale.provider';

export function SettingsVersionInfo() {
	const { t } = useLocale();
	const versionInfo = useQuery({
		...trpc.system.version.queryOptions(),
	});

	const version = versionInfo.data?.version;
	const commit = versionInfo.data?.commit;
	const buildDate = versionInfo.data?.buildDate;

	return (
		<div className='flex flex-col gap-2 text-xs mt-auto opacity-50'>
			<div className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1'>
				<span className='text-muted-foreground'>{t('Version')}</span>
				<span className='font-mono text-foreground'>{version ?? t('unknown')}</span>
				<span className='text-muted-foreground'>{t('Commit')}</span>
				<span className='font-mono text-foreground'>{commit ?? t('unknown')}</span>
				<span className='text-muted-foreground'>{t('Build date')}</span>
				<span className='font-mono text-foreground'>{buildDate || t('unknown')}</span>
			</div>
		</div>
	);
}
