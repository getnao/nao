import { LocalizedText } from '@/contexts/locale.provider';
import { EllipsisVertical } from 'lucide-react';

import { USER_ROLE_LABELS } from '@nao/shared/types';

import type { TeamMember } from './types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

interface TeamMembersListProps {
	members: TeamMember[];
	currentUserId?: string;
	isAdmin: boolean;
	onEdit?: (member: TeamMember) => void;
	onRemove?: (member: TeamMember) => void;
	extraActions?: (member: TeamMember) => React.ReactNode;
}

export function TeamMembersList({
	members,
	currentUserId,
	isAdmin,
	onEdit,
	onRemove,
	extraActions,
}: TeamMembersListProps) {
	if (members.length === 0) {
		return <div className='p-4 text-sm text-muted-foreground'><LocalizedText text={"No members found."} /></div>;
	}

	const hasActions = isAdmin && (onEdit || onRemove || extraActions);

	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead><LocalizedText text={"Name"} /></TableHead>
					<TableHead><LocalizedText text={"Email"} /></TableHead>
					<TableHead><LocalizedText text={"Role"} /></TableHead>
					{hasActions && <TableHead className='w-0' />}
				</TableRow>
			</TableHeader>
			<TableBody>
				{members.map((member) => {
					const isCurrentUser = member.id === currentUserId;
					return (
						<TableRow key={member.id}>
							<TableCell className='font-medium'>
								{member.name}
								{isCurrentUser && <span className='text-muted-foreground ml-1'><LocalizedText text={"(you)"} /></span>}
								{member.status === 'invited' && (
									<Badge variant='outline' className='ml-2'><LocalizedText text={"Invited"} /></Badge>
								)}
								{member.twoFactorEnabled && (
									<Badge variant='success' className='ml-2'>
										2FA
									</Badge>
								)}
							</TableCell>
							<TableCell className='font-mono text-muted-foreground'>{member.email}</TableCell>
							<TableCell>
								<Badge variant={member.role}>{USER_ROLE_LABELS[member.role]}</Badge>
							</TableCell>
							{hasActions && (
								<TableCell className='w-0'>
									{!isCurrentUser && (
										<MemberActions
											member={member}
											onEdit={onEdit}
											onRemove={onRemove}
											extraActions={extraActions}
										/>
									)}
								</TableCell>
							)}
						</TableRow>
					);
				})}
			</TableBody>
		</Table>
	);
}

function MemberActions({
	member,
	onEdit,
	onRemove,
	extraActions,
}: {
	member: TeamMember;
	onEdit?: (member: TeamMember) => void;
	onRemove?: (member: TeamMember) => void;
	extraActions?: (member: TeamMember) => React.ReactNode;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant='ghost' size='icon-sm'>
					<EllipsisVertical className='size-4' />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent onClick={(e) => e.stopPropagation()}>
				<DropdownMenuGroup>
					{onEdit && <DropdownMenuItem onSelect={() => onEdit(member)}><LocalizedText text={"Edit user"} /></DropdownMenuItem>}
					{extraActions?.(member)}
					{onRemove && (
						<DropdownMenuItem className='text-destructive' onSelect={() => onRemove(member)}><LocalizedText text={"Remove"} /></DropdownMenuItem>
					)}
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
