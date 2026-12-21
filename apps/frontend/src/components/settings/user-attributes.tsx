import { MEMBER_BUDGET_SOURCE_LABELS } from '@nao/shared/member-budget';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { KeyRound, Lock, Pencil, Plus, RotateCcw, Tag, Trash2 } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import type { inferRouterOutputs } from '@trpc/server';
import type { UserAttributeDefinition, UserAttributeKind, UserAttributeSource } from '@nao/shared';
import type { TrpcRouter } from '@nao/backend/trpc';

import { UpgradeToEnterprise } from '@/components/settings/upgrade-to-enterprise';
import { PersonalBudgetEditor } from '@/components/settings/user-group-user-budget';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SettingsCard } from '@/components/ui/settings-card';
import { Textarea } from '@/components/ui/textarea';
import { useLicenseFeatures } from '@/hooks/use-license';
import { formatUsd, PERIOD_LABELS } from '@/lib/member-budget';
import { getTimeAgo } from '@/lib/time-ago';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

type MemberAttributeRow = inferRouterOutputs<TrpcRouter>['userAttribute']['listForMember']['attributes'][number];
type SyncedSource = Exclude<UserAttributeSource, 'manual'>;

const SOURCE_LABELS: Record<UserAttributeSource, string> = {
	oidc: 'OIDC sign-in',
	microsoft: 'Microsoft Entra',
	manual: 'Set by an admin',
};

const CLAIM_LABELS: Record<SyncedSource, string> = {
	oidc: 'ID token claim',
	microsoft: 'Claim or Graph field',
};

const BUILT_IN_ATTRIBUTES = [
	{ name: 'email', description: 'Sign-in email' },
	{ name: 'email_domain', description: 'Email after the @' },
	{ name: 'id', description: 'nao user id' },
];

export function ProjectUserAttributes() {
	const license = useLicenseFeatures();
	const isLicensed = license.data?.['row-level-security'] === true;
	const settings = useQuery(trpc.userAttribute.settings.queryOptions());
	const saveMutation = useSaveDefinitions();
	const [edited, setEdited] = useState<UserAttributeDefinition | 'new' | null>(null);
	const [removed, setRemoved] = useState<UserAttributeDefinition | null>(null);
	const definitions = settings.data?.definitions.attributes ?? [];
	const usage = settings.data?.usage ?? {};

	const saveDefinitions = (attributes: UserAttributeDefinition[]) =>
		saveMutation.mutateAsync({ version: 1, attributes });

	return (
		<>
			<SettingsCard
				title='User attributes'
				description='Facts about each user, such as their company or region. Record rules filter on them, so one rule serves every user. Values sync from your identity provider at each sign-in, or an admin sets them.'
				unstyled
			>
				<div className='flex items-center justify-between gap-3'>
					<Badge variant='secondary' className='shrink-0'>
						{definitions.length} {definitions.length === 1 ? 'attribute' : 'attributes'}
					</Badge>
					{isLicensed ? (
						<Button type='button' onClick={() => setEdited('new')}>
							<Plus />
							Add attribute
						</Button>
					) : (
						<UpgradeToEnterprise />
					)}
				</div>
				{settings.isLoading ? (
					<p className='text-sm text-muted-foreground'>Loading attributes…</p>
				) : settings.isError ? (
					<p className='text-sm text-muted-foreground'>Failed to load attributes.</p>
				) : definitions.length > 0 ? (
					<div
						className='divide-y overflow-hidden rounded-lg border'
						role='region'
						aria-label='User attributes'
					>
						{definitions.map((definition) => (
							<AttributeDefinitionRow
								key={definition.name}
								definition={definition}
								usedBy={usage[definition.name] ?? []}
								onEdit={isLicensed ? () => setEdited(definition) : undefined}
								onRemove={() => setRemoved(definition)}
							/>
						))}
					</div>
				) : (
					<p className='text-sm text-muted-foreground'>No custom attributes yet.</p>
				)}
				<div className='flex flex-col gap-2'>
					<p className='text-xs font-medium text-muted-foreground'>Built-in, always available</p>
					<div className='divide-y overflow-hidden rounded-lg border bg-muted/30'>
						{BUILT_IN_ATTRIBUTES.map((attribute) => (
							<div key={attribute.name} className='flex items-center gap-3 px-3 py-2.5'>
								<Lock aria-hidden='true' className='size-4 shrink-0 text-muted-foreground' />
								<code className='text-sm'>user.{attribute.name}</code>
								<span className='ml-auto truncate text-xs text-muted-foreground'>
									{attribute.description}
								</span>
							</div>
						))}
					</div>
				</div>
			</SettingsCard>
			{edited !== null && (
				<AttributeDefinitionDialog
					definition={edited === 'new' ? null : edited}
					providers={settings.data?.providers ?? { oidc: false, microsoft: false }}
					onClose={() => setEdited(null)}
					onSave={(definition) =>
						saveDefinitions(
							edited === 'new'
								? [...definitions, definition]
								: definitions.map((current) =>
										current.name === definition.name ? definition : current,
									),
						)
					}
				/>
			)}
			<ConfirmationDialog
				open={removed !== null}
				onOpenChange={(open) => !open && setRemoved(null)}
				title={`Remove user.${removed?.name ?? ''}?`}
				description={describeRemoval(removed ? (usage[removed.name] ?? []) : [])}
				confirmLabel='Remove'
				isPending={saveMutation.isPending}
				error={saveMutation.error?.message}
				onConfirm={async () => {
					await saveDefinitions(definitions.filter((definition) => definition.name !== removed?.name));
					setRemoved(null);
				}}
			/>
		</>
	);
}

/** Everything stored on the user rather than resolved from groups: the only values this page can edit. */
export function UserOwnSettings({ userId, isBudgetLicensed }: { userId: string; isBudgetLicensed: boolean }) {
	const license = useLicenseFeatures();
	const isAttributesLicensed = license.data?.['row-level-security'] === true;
	const attributes = useQuery(trpc.userAttribute.listForMember.queryOptions({ userId }));
	const [editedAttribute, setEditedAttribute] = useState<MemberAttributeRow | null>(null);
	const [isBudgetDialogOpen, setIsBudgetDialogOpen] = useState(false);
	const definedAttributes = attributes.data?.attributes.filter((attribute) => attribute.kind !== 'built-in') ?? [];
	const canEditAttributes = isAttributesLicensed && attributes.data?.canSetValues === true;

	return (
		<section className='flex min-w-0 flex-col gap-2'>
			<div className='flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1'>
				<h3 className='text-sm font-medium'>Set for this user</h3>
				<div className='flex items-center gap-2 text-xs text-muted-foreground'>
					<Link
						to='/settings/project/user-groups'
						search={{ tab: 'attributes' }}
						className='underline-offset-2 hover:text-foreground hover:underline'
					>
						Manage attributes
					</Link>
					<span aria-hidden='true'>·</span>
					<Link
						to='/settings/project/budgets'
						search={{ tab: 'advanced' }}
						className='underline-offset-2 hover:text-foreground hover:underline'
					>
						All budgets
					</Link>
				</div>
			</div>
			<dl className='divide-y rounded-lg border'>
				{attributes.isLoading || attributes.isError ? (
					<OwnSettingRow label='Attributes' source=''>
						{attributes.isError ? 'Failed to load' : 'Loading…'}
					</OwnSettingRow>
				) : definedAttributes.length === 0 ? (
					<OwnSettingRow label='Attributes' source=''>
						<span className='text-muted-foreground'>None defined in this project</span>
					</OwnSettingRow>
				) : (
					<>
						{!attributes.data?.canSetValues && (
							<p className='px-3 py-2 text-xs text-muted-foreground'>
								This user reaches the project through their organization role. Add them to the project
								to set values here.
							</p>
						)}
						{definedAttributes.map((attribute) => (
							<OwnSettingRow
								key={attribute.name}
								label={attribute.name}
								source={describeAttributeSource(attribute)}
								onEdit={canEditAttributes ? () => setEditedAttribute(attribute) : undefined}
							>
								<AttributeValues values={attribute.values} />
							</OwnSettingRow>
						))}
					</>
				)}
				<UserBudgetRow
					userId={userId}
					isLicensed={isBudgetLicensed}
					onEdit={() => setIsBudgetDialogOpen(true)}
				/>
			</dl>
			{editedAttribute && (
				<EditAttributeDialog
					userId={userId}
					attribute={editedAttribute}
					onClose={() => setEditedAttribute(null)}
				/>
			)}
			<Dialog open={isBudgetDialogOpen} onOpenChange={setIsBudgetDialogOpen}>
				<DialogContent className='sm:max-w-xl'>
					<DialogHeader>
						<DialogTitle>Personal budget</DialogTitle>
						<DialogDescription>A personal budget replaces the group and default budgets.</DialogDescription>
					</DialogHeader>
					<PersonalBudgetEditor userId={userId} isLicensed={isBudgetLicensed} />
				</DialogContent>
			</Dialog>
		</section>
	);
}

/** The values record rules resolve against for one user, with the query state to show while they load or fail. */
export function useMemberAttributeValues(userId: string) {
	const attributes = useQuery(trpc.userAttribute.listForMember.queryOptions({ userId }));
	return {
		values: attributes.data
			? Object.fromEntries(attributes.data.attributes.map((attribute) => [attribute.name, attribute.values]))
			: undefined,
		isError: attributes.isError,
		refetch: attributes.refetch,
	};
}

function AttributeValues({ values }: { values: readonly string[] }) {
	if (values.length === 0) {
		return <span className='text-muted-foreground'>Not set, so rules on it match no rows</span>;
	}
	return (
		<span className='flex flex-wrap gap-1.5'>
			{values.map((value) => (
				<Badge key={value} variant='secondary' className='font-normal'>
					{value}
				</Badge>
			))}
		</span>
	);
}

function UserBudgetRow({ userId, isLicensed, onEdit }: { userId: string; isLicensed: boolean; onEdit: () => void }) {
	const budget = useQuery({ ...trpc.memberBudget.getForMember.queryOptions({ userId }), enabled: isLicensed });
	if (!isLicensed) {
		return (
			<OwnSettingRow label='Budget' source='Enterprise'>
				<UpgradeToEnterprise />
			</OwnSettingRow>
		);
	}
	if (!budget.data) {
		return (
			<OwnSettingRow label='Budget' source=''>
				{budget.isError ? 'Failed to load' : 'Loading…'}
			</OwnSettingRow>
		);
	}

	const { spendUsd, personalLimitUsd, inheritedLimitUsd, inheritedSource, period } = budget.data;
	const periodLabel = PERIOD_LABELS[period].toLowerCase();
	const limitUsd = personalLimitUsd ?? inheritedLimitUsd;
	const usedPercent = limitUsd > 0 ? Math.min(100, Math.round((spendUsd / limitUsd) * 100)) : 0;
	return (
		<OwnSettingRow
			label='Budget'
			source={personalLimitUsd === null ? MEMBER_BUDGET_SOURCE_LABELS[inheritedSource] : 'Set by an admin'}
			onEdit={onEdit}
		>
			<span className='flex flex-wrap items-center gap-x-3 gap-y-1'>
				<span>
					{formatUsd(spendUsd, 2)} {limitUsd > 0 ? `of ${formatUsd(limitUsd)}` : 'spent · no limit'} /{' '}
					{periodLabel}
				</span>
				{limitUsd > 0 && (
					<span className='h-1 w-20 overflow-hidden rounded-full bg-muted'>
						<span className='block h-full bg-primary' style={{ width: `${usedPercent}%` }} />
					</span>
				)}
			</span>
		</OwnSettingRow>
	);
}

function OwnSettingRow({
	label,
	source,
	onEdit,
	children,
}: {
	label: string;
	source: string;
	onEdit?: () => void;
	children: React.ReactNode;
}) {
	return (
		<div className='grid min-h-10 grid-cols-[6.5rem_minmax(0,1fr)_1.75rem] items-center gap-x-3 gap-y-0.5 px-3 py-1.5 sm:grid-cols-[7rem_minmax(0,1fr)_auto_1.75rem]'>
			<dt className='truncate text-sm text-muted-foreground' title={label}>
				{label}
			</dt>
			<dd className='min-w-0 text-sm'>{children}</dd>
			<dd className='col-start-2 row-start-2 text-xs text-muted-foreground sm:col-start-auto sm:row-start-auto'>
				{source}
			</dd>
			<dd className='col-start-3 row-start-1 sm:col-start-auto sm:row-start-auto'>
				{onEdit && (
					<Button
						type='button'
						size='icon-sm'
						variant='ghost'
						className='rounded-full'
						aria-label={`Edit ${label}`}
						onClick={onEdit}
					>
						<Pencil />
					</Button>
				)}
			</dd>
		</div>
	);
}

function EditAttributeDialog({
	userId,
	attribute,
	onClose,
}: {
	userId: string;
	attribute: MemberAttributeRow;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const isSynced = attribute.source === 'oidc' || attribute.source === 'microsoft';
	const isOverridden = attribute.overriddenAt !== undefined;
	const [draft, setDraft] = useState(attribute.values.join('\n'));
	const overrideMutation = useMutation(
		trpc.userAttribute.setOverride.mutationOptions({
			onSuccess: async () => {
				await queryClient.invalidateQueries({ queryKey: [['userAttribute']] });
				onClose();
			},
		}),
	);
	const save = (values: string[] | null) => overrideMutation.mutate({ userId, name: attribute.name, values });
	const draftValues = attribute.kind === 'list' ? splitValues(draft) : [draft.trim()].filter(Boolean);

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className='sm:max-w-md'>
				<DialogHeader>
					<DialogTitle>Edit {attribute.name}</DialogTitle>
					<DialogDescription>
						{isSynced
							? `Synced from ${SOURCE_LABELS[attribute.source as SyncedSource]} at each sign-in. An override wins until it is reset.`
							: 'Set by an admin. Record rules filter this user’s rows with it.'}
					</DialogDescription>
				</DialogHeader>
				<Field label={isSynced ? 'Override value' : 'Value'}>
					{attribute.kind === 'list' ? (
						<Textarea
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
							placeholder={'EU\nUS'}
							className='min-h-24'
						/>
					) : (
						<Input value={draft} onChange={(event) => setDraft(event.target.value)} />
					)}
				</Field>
				{attribute.kind === 'list' && (
					<p className='-mt-2 text-xs text-muted-foreground'>One value per line.</p>
				)}
				{overrideMutation.error && <p className='text-sm text-destructive'>{overrideMutation.error.message}</p>}
				<DialogFooter className='sm:justify-between'>
					{isOverridden ? (
						<Button
							type='button'
							variant='ghost'
							disabled={overrideMutation.isPending}
							onClick={() => save(null)}
						>
							<RotateCcw />
							{isSynced ? 'Reset to synced value' : 'Clear value'}
						</Button>
					) : (
						<span />
					)}
					<div className='flex gap-2'>
						<Button type='button' variant='outline' onClick={onClose}>
							Cancel
						</Button>
						<Button type='button' disabled={overrideMutation.isPending} onClick={() => save(draftValues)}>
							Save
						</Button>
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function AttributeDefinitionRow({
	definition,
	usedBy,
	onEdit,
	onRemove,
}: {
	definition: UserAttributeDefinition;
	usedBy: string[];
	onEdit?: () => void;
	onRemove: () => void;
}) {
	return (
		<div className='flex items-start gap-3 p-3'>
			<Tag aria-hidden='true' className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
			<div className='min-w-0 flex-1'>
				<div className='flex flex-wrap items-center gap-2'>
					<code className='text-sm font-medium'>user.{definition.name}</code>
					<Badge variant='outline'>{definition.kind === 'list' ? 'List of values' : 'One value'}</Badge>
				</div>
				<div className='mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground'>
					<KeyRound aria-hidden='true' className='size-3.5' />
					<span>{SOURCE_LABELS[definition.source]}</span>
					{definition.claim && (
						<>
							<span>·</span>
							<Badge variant='secondary' className='font-mono'>
								{definition.claim}
							</Badge>
						</>
					)}
				</div>
			</div>
			<span className='shrink-0 self-center text-xs text-muted-foreground' title={usedBy.join(', ')}>
				{usedBy.length === 0
					? 'Not used yet'
					: `Used by ${usedBy.length} ${usedBy.length === 1 ? 'group' : 'groups'}`}
			</span>
			<div className='flex shrink-0 items-center gap-1'>
				{onEdit && (
					<Button
						type='button'
						size='icon-sm'
						variant='ghost'
						className='rounded-full'
						aria-label={`Edit ${definition.name}`}
						onClick={onEdit}
					>
						<Pencil />
					</Button>
				)}
				<Button
					type='button'
					size='icon-sm'
					variant='ghost'
					className='rounded-full'
					aria-label={`Remove ${definition.name}`}
					onClick={onRemove}
				>
					<Trash2 />
				</Button>
			</div>
		</div>
	);
}

function AttributeDefinitionDialog({
	definition,
	providers,
	onClose,
	onSave,
}: {
	definition: UserAttributeDefinition | null;
	providers: Record<SyncedSource, boolean>;
	onClose: () => void;
	onSave: (definition: UserAttributeDefinition) => Promise<unknown>;
}) {
	const [name, setName] = useState(definition?.name ?? '');
	const [kind, setKind] = useState<UserAttributeKind>(definition?.kind ?? 'single');
	const [source, setSource] = useState<UserAttributeSource>(definition?.source ?? defaultSource(providers));
	const [claim, setClaim] = useState(definition?.claim ?? '');
	const [error, setError] = useState<string | null>(null);
	const [isSaving, setIsSaving] = useState(false);

	const submit = async () => {
		setIsSaving(true);
		setError(null);
		try {
			await onSave({ name: name.trim(), kind, source, ...(source === 'manual' ? {} : { claim: claim.trim() }) });
			onClose();
		} catch (saveError) {
			setError(saveError instanceof Error ? saveError.message : 'Failed to save the attribute.');
		} finally {
			setIsSaving(false);
		}
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className='sm:max-w-lg'>
				<DialogHeader>
					<DialogTitle>{definition ? `Edit user.${definition.name}` : 'Add attribute'}</DialogTitle>
					<DialogDescription>
						Record rules compare a column with it, or read it as {'{{user.name}}'} in SQL.
					</DialogDescription>
				</DialogHeader>
				<div className='flex flex-col gap-4'>
					{!definition && (
						<Field label='Name'>
							<Input
								value={name}
								onChange={(event) => setName(event.target.value)}
								placeholder='region'
								className='font-mono'
							/>
						</Field>
					)}
					<Field label='Values'>
						<Select value={kind} onValueChange={(value) => setKind(value as UserAttributeKind)}>
							<SelectTrigger className='w-full'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value='single'>One value</SelectItem>
								<SelectItem value='list'>List of values (matched with IN)</SelectItem>
							</SelectContent>
						</Select>
					</Field>
					<Field label='Source'>
						<div className='grid grid-cols-3 gap-2'>
							{(['oidc', 'microsoft', 'manual'] as const).map((option) => {
								const isAvailable = option === 'manual' || providers[option] || option === source;
								return (
									<button
										key={option}
										type='button'
										disabled={!isAvailable}
										title={isAvailable ? undefined : 'Not configured on this instance'}
										onClick={() => setSource(option)}
										className={cn(
											'rounded-lg border px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50',
											source === option && 'border-primary bg-primary/5 text-primary',
										)}
									>
										{SOURCE_LABELS[option]}
									</button>
								);
							})}
						</div>
					</Field>
					{source !== 'manual' && (
						<>
							<Field label={CLAIM_LABELS[source]}>
								<Input
									value={claim}
									onChange={(event) => setClaim(event.target.value)}
									placeholder={source === 'microsoft' ? 'department' : 'company'}
									className='font-mono'
								/>
							</Field>
							<ClaimPreview provider={source} claim={claim} />
						</>
					)}
					{error && <p className='text-sm text-destructive'>{error}</p>}
				</div>
				<DialogFooter>
					<Button type='button' variant='outline' onClick={onClose}>
						Cancel
					</Button>
					<Button type='button' disabled={isSaving} onClick={submit}>
						{definition ? 'Save' : 'Add attribute'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function ClaimPreview({ provider, claim }: { provider: SyncedSource; claim: string }) {
	const deferredClaim = useDeferredValue(claim.trim());
	const preview = useQuery({
		...trpc.userAttribute.previewClaim.queryOptions({ provider, claim: deferredClaim }),
		enabled: deferredClaim.length > 0,
	});
	if (!deferredClaim || !preview.data) {
		return null;
	}
	return (
		<div className='rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground'>
			{preview.data.status === 'no-token' ? (
				`Sign in with ${SOURCE_LABELS[provider]} to preview this claim from your own token.`
			) : preview.data.status === 'absent' ? (
				provider === 'microsoft' ? (
					'Not in your ID token: nao reads it from Microsoft Graph at sign-in.'
				) : (
					'Your last sign-in token has no such claim.'
				)
			) : (
				<>
					From your last sign-in:{' '}
					<span className='font-medium text-foreground'>{preview.data.values.join(', ') || '(empty)'}</span>
				</>
			)}
		</div>
	);
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<label className='flex flex-col gap-1.5 text-sm font-medium'>
			{label}
			{children}
		</label>
	);
}

function useSaveDefinitions() {
	const queryClient = useQueryClient();
	return useMutation(
		trpc.userAttribute.saveDefinitions.mutationOptions({
			onSuccess: async () => {
				await queryClient.invalidateQueries({ queryKey: [['userAttribute']] });
			},
		}),
	);
}

function describeAttributeSource(attribute: MemberAttributeRow): string {
	if (attribute.source !== 'oidc' && attribute.source !== 'microsoft') {
		return 'Set by an admin';
	}
	const provider = SOURCE_LABELS[attribute.source];
	if (attribute.overriddenAt) {
		const synced = attribute.syncedValues?.join(', ');
		return synced ? `Overridden · ${provider} sends ${synced}` : `Overridden by an admin`;
	}
	return attribute.syncedAt
		? `${provider} · ${getTimeAgo(new Date(attribute.syncedAt).getTime()).humanReadable}`
		: `${provider} · at next sign-in`;
}

function describeRemoval(usedBy: string[]): string {
	if (usedBy.length === 0) {
		return 'Stored values are kept until you add it again.';
	}
	return `Rules in ${usedBy.join(', ')} read it. Once removed, those rules match no rows until you edit them.`;
}

function defaultSource(providers: Record<SyncedSource, boolean>): UserAttributeSource {
	if (providers.oidc) {
		return 'oidc';
	}
	return providers.microsoft ? 'microsoft' : 'manual';
}

function splitValues(draft: string): string[] {
	return draft
		.split('\n')
		.map((value) => value.trim())
		.filter(Boolean);
}
