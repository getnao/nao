import { useLocale } from '@/contexts/locale.provider';

export function ErrorMessage({ message }: { message: string }) {
	const { t } = useLocale();
	return <div className='text-sm text-destructive p-3 bg-destructive/10 rounded-md'>{t(message)}</div>;
}
