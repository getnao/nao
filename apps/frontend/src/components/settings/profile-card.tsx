import { LogOut, Pen } from 'lucide-react';
import { SettingsCard } from '../ui/settings-card';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/contexts/locale.provider';

interface UserProfileCardProps {
	name?: string;
	email?: string;
	onEdit: () => void;
	onSignOut: () => void;
}

export function UserProfileCard({ name, email, onEdit, onSignOut }: UserProfileCardProps) {
	const { t } = useLocale();
	return (
		<SettingsCard className='flex flex-row items-center justify-between'>
			<div className='flex flex-row gap-4'>
				{name && <Avatar username={name} size='xl' />}
				<div className='text-left'>
					<h2 className='text-lg font-medium text-foreground'>{name}</h2>
					<p className='text-sm text-muted-foreground'>{email}</p>
				</div>
			</div>

			<div className='flex flex-row gap-2'>
				<Button variant='secondary' size='sm' onClick={onEdit}>
					<Pen />
					{t('Edit')}
				</Button>
				<Button variant='destructive-soft' size='sm' onClick={onSignOut}>
					<LogOut />
					{t('Sign out')}
				</Button>
			</div>
		</SettingsCard>
	);
}
