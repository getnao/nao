import { useLocale } from '@/contexts/locale.provider';

interface LocaleSwitcherProps {
	className?: string;
}

export function LocaleSwitcher({ className }: LocaleSwitcherProps) {
	const { locale, setLocale, t } = useLocale();

	return (
		<select
			aria-label={t('Interface language')}
			value={locale}
			onChange={(event) => setLocale(event.target.value as 'en-US' | 'zh-CN')}
			className={[
				'h-9 rounded-md border border-input bg-background px-2.5 text-sm text-foreground shadow-sm',
				'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
				className,
			]
				.filter(Boolean)
				.join(' ')}
		>
			<option value='zh-CN'>简体中文</option>
			<option value='en-US'>English</option>
		</select>
	);
}
