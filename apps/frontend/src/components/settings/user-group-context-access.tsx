import { formatLocaleText } from '@/contexts/locale.provider';
import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import {
	columnSecurityTableKey,
	EMPTY_PROJECT_COLUMN_SECURITY,
	EMPTY_PROJECT_ROW_SECURITY,
	EMPTY_USER_GROUP_COLUMN_POLICIES,
	EMPTY_USER_GROUP_ROW_POLICIES,
	filterProjectColumnSecurityByDatabaseContext,
	filterProjectRowSecurityByDatabaseContext,
	isDatabaseContextTableGranted,
	matchesDatabaseContextPattern,
	normalizeDatabaseContextAccess,
	normalizeDatabaseContextPatterns,
	rowSecurityTableKey,
} from '@nao/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
	DatabaseContextAccess,
	DatabaseContextGrant,
	DatabaseSchemaGrant,
	DatabaseTableGrant,
	DocsContextAccess,
	FilesContextAccess,
	ProjectColumnSecurity,
	ProjectRowSecurity,
	SensitiveColumnDefinition,
	SensitiveTableDefinition,
	UserGroupColumnPolicies,
	UserGroupRowPolicies,
} from '@nao/shared';

import { FileExplorerIcon } from '@/components/settings/file-explorer-icon';
import { UpgradeToEnterprise } from '@/components/settings/upgrade-to-enterprise';
import { UserGroupColumnRows } from '@/components/settings/user-group-column-security';
import { UserGroupContextModeSelector } from '@/components/settings/user-group-context-mode-selector';
import { UserGroupRowSecurity, UserGroupTableRecordAccess } from '@/components/settings/user-group-row-security';
import {
	DOCS_TREE_LABELS,
	FileTreeAccessRoot,
	getFileTreeSelectionCount,
	getUnavailableFileTreeGrants,
	PROJECT_FILES_TREE_LABELS,
	UnavailableFileTreeGrants,
} from '@/components/settings/user-group-file-tree-access';
import { UserGroupSwitchRow } from '@/components/settings/user-group-switch-row';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
	getAutoExpandKeys,
	getSingleChildFolderChain,
	getTreeNodePadding,
	removeExpandedSubtree,
} from '@/lib/tree-expansion';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

export interface DatabaseContextObject {
	databaseType: string;
	database: string;
	schema: string;
	table: string;
	columns?: string[];
}

interface UserGroupDataAccessProps {
	databaseAccess: DatabaseContextAccess;
	docsAccess?: DocsContextAccess;
	filesAccess?: FilesContextAccess;
	columnSecurity?: ProjectColumnSecurity;
	columnPolicies?: UserGroupColumnPolicies;
	rowSecurity?: ProjectRowSecurity;
	rowPolicies?: UserGroupRowPolicies;
	isColumnSecurityLicensed?: boolean;
	columnSecurityState?: 'loading' | 'error' | 'ready';
	rowSecurityState?: 'loading' | 'error' | 'ready';
	showRowPolicyValidationErrors?: boolean;
	onDatabaseAccessChange: (access: DatabaseContextAccess) => void;
	onDocsAccessChange?: (access: DocsContextAccess) => void;
	onFilesAccessChange?: (access: FilesContextAccess) => void;
	onColumnPoliciesChange?: (policies: UserGroupColumnPolicies) => void;
	onRowPoliciesChange?: (policies: UserGroupRowPolicies) => void;
	onRetryColumnSecurity?: () => void;
	onRetryRowSecurity?: () => void;
}

export function UserGroupDataAccess({
	databaseAccess,
	docsAccess,
	filesAccess,
	columnSecurity = EMPTY_PROJECT_COLUMN_SECURITY,
	columnPolicies = EMPTY_USER_GROUP_COLUMN_POLICIES,
	rowSecurity = EMPTY_PROJECT_ROW_SECURITY,
	rowPolicies = EMPTY_USER_GROUP_ROW_POLICIES,
	isColumnSecurityLicensed = false,
	columnSecurityState = 'ready',
	rowSecurityState = 'ready',
	showRowPolicyValidationErrors = false,
	onDatabaseAccessChange,
	onDocsAccessChange = () => undefined,
	onFilesAccessChange = () => undefined,
	onColumnPoliciesChange = () => undefined,
	onRowPoliciesChange = () => undefined,
	onRetryColumnSecurity = () => undefined,
	onRetryRowSecurity = () => undefined,
}: UserGroupDataAccessProps) {
	const { t } = useLocale();
	const catalog = useQuery(trpc.userGroup.contextCatalog.queryOptions());
	const docsCatalog = useQuery(trpc.userGroup.docsContextCatalog.queryOptions());
	const filesCatalog = useQuery(trpc.userGroup.filesContextCatalog.queryOptions());
	const [search, setSearch] = useState('');
	const [draftPattern, setDraftPattern] = useState('');

	const objects = catalog.data?.objects ?? [];
	const docsEntries = docsCatalog.data?.entries ?? [];
	const filesEntries = filesCatalog.data?.entries ?? [];
	const unavailableGrants =
		catalog.isLoading || catalog.isError ? [] : getUnavailableDatabaseContextGrants(databaseAccess, objects);
	const unavailableDocsGrants =
		docsAccess === undefined || docsCatalog.isLoading || docsCatalog.isError
			? []
			: getUnavailableFileTreeGrants(docsAccess, docsEntries);
	const unavailableFilesGrants =
		filesAccess === undefined || filesCatalog.isLoading || filesCatalog.isError
			? []
			: getUnavailableFileTreeGrants(filesAccess, filesEntries);
	const combinedMode =
		databaseAccess.mode === 'all' &&
		(docsAccess === undefined || docsAccess.mode === 'all') &&
		(filesAccess === undefined || filesAccess.mode === 'all')
			? 'all'
			: 'restricted';
	const isSearchEnabled = combinedMode === 'restricted';
	const isSearching = isSearchEnabled && search.trim().length > 0;
	const accessibleColumnSecurity = filterProjectColumnSecurityByDatabaseContext(columnSecurity, databaseAccess);
	const accessibleRowSecurity = filterProjectRowSecurityByDatabaseContext(rowSecurity, databaseAccess);
	const unavailableColumnPolicyTables =
		catalog.isLoading || catalog.isError
			? []
			: accessibleColumnSecurity.tables.filter(
					(table) =>
						columnPolicies.policies.some(
							(policy) => columnSecurityTableKey(policy) === columnSecurityTableKey(table),
						) &&
						!objects.some((object) => columnSecurityTableKey(object) === columnSecurityTableKey(table)),
				);
	const unavailableRowPolicyTables =
		catalog.isLoading || catalog.isError
			? []
			: accessibleRowSecurity.tables.filter(
					(table) =>
						rowPolicies.policies.some(
							(policy) => rowSecurityTableKey(policy) === rowSecurityTableKey(table),
						) && !objects.some((object) => rowSecurityTableKey(object) === rowSecurityTableKey(table)),
				);
	const treeObjects = isSearchEnabled
		? filterDatabaseContextObjects(objects, search, accessibleColumnSecurity, accessibleRowSecurity)
		: objects;
	const tableSummary = getDatabaseContextTableSelectionSummary(databaseAccess, objects);
	const docsCount = docsAccess === undefined ? undefined : getFileTreeSelectionCount(docsAccess, docsEntries);
	const filesCount = filesAccess === undefined ? undefined : getFileTreeSelectionCount(filesAccess, filesEntries);

	return (
		<div className='flex flex-col gap-4'>
			<p className='text-sm text-muted-foreground'><LocalizedText text={"Choose the tables, records, sensitive fields, docs, and project files this group can access. A person may receive additional access through other groups."} /></p>
			<UserGroupContextModeSelector
				mode={combinedMode}
				everythingDescription='All current and future tables, docs, and project files.'
				specificDescription='Choose tables, folders, and files.'
				onEverything={() => {
					onDatabaseAccessChange({ mode: 'all', strict: databaseAccess.strict });
					if (docsAccess !== undefined) {
						onDocsAccessChange({ mode: 'all' });
					}
					if (filesAccess !== undefined) {
						onFilesAccessChange({ mode: 'all' });
					}
				}}
				onSpecific={() => {
					if (databaseAccess.mode === 'all') {
						onDatabaseAccessChange({
							mode: 'restricted',
							strict: databaseAccess.strict,
							grants: [],
							patterns: [],
						});
					}
					if (docsAccess?.mode === 'all') {
						onDocsAccessChange({ mode: 'restricted', grants: [] });
					}
					if (filesAccess?.mode === 'all') {
						onFilesAccessChange({ mode: 'restricted', grants: [] });
					}
				}}
			/>
			<div className='flex flex-col gap-2 sm:flex-row sm:items-center'>
				{isSearchEnabled && (
					<Input
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder={t("Search tables, columns, docs, and files")}
						aria-label={t("Search context")}
						className='min-w-0'
					/>
				)}
				<Badge variant='secondary' className='w-fit whitespace-nowrap'>
					{tableSummary}
					{docsCount !== undefined && ` · ${docsCount} ${docsCount === 1 ? 'doc' : 'docs'}`}
					{filesCount !== undefined && ` · ${filesCount} ${filesCount === 1 ? 'file' : 'files'}`}
				</Badge>
				{!isColumnSecurityLicensed &&
					(accessibleColumnSecurity.tables.length > 0 || accessibleRowSecurity.tables.length > 0) && (
						<UpgradeToEnterprise />
					)}
			</div>
			<div data-testid='combined-context-tree' className='h-80 overflow-auto rounded-lg border'>
				<ul>
					{catalog.isLoading ? (
						<ContextTreeStatusRow label={t("Database tables")} status='Loading...' />
					) : catalog.isError ? (
						<ContextTreeStatusRow
							label={t("Database tables")}
							status='Failed to load'
							onRetry={() => catalog.refetch()}
						/>
					) : treeObjects.length > 0 ? (
						<DatabaseContextTree
							objects={treeObjects}
							selectionObjects={objects}
							databaseAccess={databaseAccess}
							onChange={onDatabaseAccessChange}
							isSearching={
								isSearching || (databaseAccess.mode === 'restricted' && draftPattern.trim().length > 0)
							}
							search={isSearchEnabled ? search : ''}
							draftPattern={draftPattern}
							columnSecurity={accessibleColumnSecurity}
							columnPolicies={columnPolicies}
							rowSecurity={accessibleRowSecurity}
							rowPolicies={rowPolicies}
							isColumnSecurityLicensed={isColumnSecurityLicensed}
							showRowPolicyValidationErrors={showRowPolicyValidationErrors}
							onColumnPoliciesChange={onColumnPoliciesChange}
							onRowPoliciesChange={onRowPoliciesChange}
						/>
					) : (
						<ContextTreeStatusRow
							label={t("Database tables")}
							status={isSearching ? 'No matches' : 'No synced tables'}
						/>
					)}
					{isColumnSecurityLicensed && columnSecurityState !== 'ready' && (
						<ContextTreeStatusRow
							label={t("Hidden columns")}
							status={columnSecurityState === 'loading' ? 'Loading...' : 'Failed to load'}
							onRetry={columnSecurityState === 'error' ? onRetryColumnSecurity : undefined}
						/>
					)}
					{isColumnSecurityLicensed && rowSecurityState !== 'ready' && (
						<ContextTreeStatusRow
							label={t("Record access rules")}
							status={rowSecurityState === 'loading' ? 'Loading...' : 'Failed to load'}
							onRetry={rowSecurityState === 'error' ? onRetryRowSecurity : undefined}
						/>
					)}
					{docsAccess !== undefined && (
						<FileTreeAccessRoot
							labels={DOCS_TREE_LABELS}
							entries={docsEntries}
							access={docsAccess}
							search={isSearchEnabled ? search : ''}
							searching={isSearching}
							syncState={docsCatalog.data?.syncState}
							isLoading={docsCatalog.isLoading}
							isError={docsCatalog.isError}
							disabled={combinedMode === 'all'}
							onRetry={() => docsCatalog.refetch()}
							onChange={onDocsAccessChange}
						/>
					)}
					{filesAccess !== undefined && (
						<FileTreeAccessRoot
							labels={PROJECT_FILES_TREE_LABELS}
							entries={filesEntries}
							access={filesAccess}
							search={isSearchEnabled ? search : ''}
							searching={isSearching}
							syncState={filesCatalog.data?.syncState}
							isLoading={filesCatalog.isLoading}
							isError={filesCatalog.isError}
							disabled={combinedMode === 'all'}
							onRetry={() => filesCatalog.refetch()}
							onChange={onFilesAccessChange}
						/>
					)}
				</ul>
			</div>
			{databaseAccess.mode === 'restricted' && unavailableGrants.length > 0 && (
				<UnavailableSelections
					grants={unavailableGrants}
					databaseAccess={databaseAccess}
					onChange={onDatabaseAccessChange}
				/>
			)}
			{unavailableColumnPolicyTables.length > 0 && (
				<UnavailableColumnPolicies
					tables={unavailableColumnPolicyTables}
					policies={columnPolicies}
					isLicensed={isColumnSecurityLicensed}
					onChange={onColumnPoliciesChange}
				/>
			)}
			{unavailableRowPolicyTables.length > 0 && (
				<UserGroupRowSecurity
					registry={{ version: 1, tables: unavailableRowPolicyTables }}
					databaseAccess={databaseAccess}
					policies={rowPolicies}
					isLicensed={isColumnSecurityLicensed}
					showValidationErrors={showRowPolicyValidationErrors}
					onChange={onRowPoliciesChange}
				/>
			)}
			{docsAccess?.mode === 'restricted' && unavailableDocsGrants.length > 0 && (
				<UnavailableFileTreeGrants
					labels={DOCS_TREE_LABELS}
					grants={unavailableDocsGrants}
					access={docsAccess}
					onChange={onDocsAccessChange}
				/>
			)}
			{filesAccess?.mode === 'restricted' && unavailableFilesGrants.length > 0 && (
				<UnavailableFileTreeGrants
					labels={PROJECT_FILES_TREE_LABELS}
					grants={unavailableFilesGrants}
					access={filesAccess}
					onChange={onFilesAccessChange}
				/>
			)}
			{databaseAccess.mode === 'restricted' && (
				<DynamicPatterns
					access={databaseAccess}
					objects={objects}
					draftPattern={draftPattern}
					onDraftPatternChange={setDraftPattern}
					onChange={onDatabaseAccessChange}
				/>
			)}
			<div className='border-t pt-5'>
				<UserGroupSwitchRow
					id='user-group-context-strict'
					label={t("Strict mode")}
					description={t("Block SQL queries to tables outside the user's combined group access.")}
					checked={databaseAccess.strict}
					onCheckedChange={(strict) => onDatabaseAccessChange({ ...databaseAccess, strict })}
				/>
			</div>
		</div>
	);
}

function ContextTreeStatusRow({ label, status, onRetry }: { label: string; status: string; onRetry?: () => void }) {
	return (
		<li className='flex h-8 items-center gap-2 px-3 text-sm text-muted-foreground'>
			<span className='min-w-0 flex-1 truncate'>{label}</span>
			<span className={cn('text-xs', status === 'Failed to load' && 'text-destructive')}>{status}</span>
			{onRetry && (
				<Button type='button' size='sm' variant='ghost' className='h-6 px-2 text-xs' onClick={onRetry}><LocalizedText text={"Retry"} /></Button>
			)}
		</li>
	);
}

function DynamicPatterns({
	access,
	objects,
	draftPattern,
	onDraftPatternChange,
	onChange,
}: {
	access: Extract<DatabaseContextAccess, { mode: 'restricted' }>;
	objects: DatabaseContextObject[];
	draftPattern: string;
	onDraftPatternChange: (pattern: string) => void;
	onChange: (access: DatabaseContextAccess) => void;
}) {
	const { t: translateSettingsTemplate } = useLocale();
	const { t } = useLocale();
	const normalizedDraft = normalizeDatabaseContextPatterns([draftPattern])[0];
	const draftMatchCount = normalizedDraft ? countPatternMatches(normalizedDraft, objects) : 0;

	const addPattern = () => {
		if (!normalizedDraft) {
			return;
		}
		onChange(
			normalizeDatabaseContextAccess({
				...access,
				patterns: [...access.patterns, normalizedDraft],
			}),
		);
		onDraftPatternChange('');
	};

	return (
		<div className='flex flex-col gap-3 border-t pt-4'>
			<div>
				<h3 className='text-sm font-medium'><LocalizedText text={"Dynamic table patterns"} /></h3>
				<p className='text-xs text-muted-foreground'><LocalizedText text={"Match schema.table across every configured database. New matching tables are included after sync."} /></p>
			</div>
			<div className='flex gap-2'>
				<Input
					value={draftPattern}
					onChange={(event) => onDraftPatternChange(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === 'Enter') {
							event.preventDefault();
							addPattern();
						}
					}}
					placeholder={t("main.* or sales.customer_*")}
					aria-label={t("Dynamic table pattern")}
					maxLength={255}
					className='min-w-0'
				/>
				<Button type='button' variant='outline' className='shrink-0 rounded-full' onClick={addPattern}><LocalizedText text={"Add pattern"} /></Button>
			</div>
			{normalizedDraft && (
				<p className='text-xs text-primary'>
					{draftMatchCount}<LocalizedText text={" current "} />{draftMatchCount === 1 ? <LocalizedText text={"match"} /> : <LocalizedText text={"matches"} />}<LocalizedText text={" · future matching tables are included"} /></p>
			)}
			{access.patterns.length > 0 && (
				<ul className='mt-1 rounded-lg border'>
					{access.patterns.map((pattern) => {
						const matchCount = countPatternMatches(pattern, objects);
						return (
							<li
								key={pattern}
								className='flex min-h-10 items-center gap-2 border-b px-3 py-1.5 last:border-b-0'
							>
								<span className='min-w-0 flex-1 break-all font-mono text-xs'>{pattern}</span>
								<span className='shrink-0 text-xs text-muted-foreground'>
									{matchCount} {matchCount === 1 ? <LocalizedText text={"table"} /> : <LocalizedText text={"tables"} />}
								</span>
								<Button
									type='button'
									size='icon'
									variant='ghost'
									className='size-7 shrink-0 rounded-full'
									aria-label={formatLocaleText(translateSettingsTemplate, "Remove dynamic pattern {0}", [pattern])}
									onClick={() =>
										onChange(
											normalizeDatabaseContextAccess({
												...access,
												patterns: access.patterns.filter(
													(savedPattern) => savedPattern !== pattern,
												),
											}),
										)
									}
								>
									<X className='size-3.5' />
								</Button>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}

function ignoreColumnPoliciesChange(policies: UserGroupColumnPolicies): void {
	void policies;
}

function ignoreRowPoliciesChange(policies: UserGroupRowPolicies): void {
	void policies;
}

export function DatabaseContextTree({
	objects,
	selectionObjects,
	databaseAccess,
	onChange,
	isSearching,
	search = '',
	draftPattern,
	showDatabaseRoot = true,
	showSelectionSourceLabels = true,
	checkFullySelectedSchemas = false,
	columnSecurity = EMPTY_PROJECT_COLUMN_SECURITY,
	columnPolicies = EMPTY_USER_GROUP_COLUMN_POLICIES,
	rowSecurity = EMPTY_PROJECT_ROW_SECURITY,
	rowPolicies = EMPTY_USER_GROUP_ROW_POLICIES,
	isColumnSecurityLicensed = false,
	showRowPolicyValidationErrors = false,
	onColumnPoliciesChange = ignoreColumnPoliciesChange,
	onRowPoliciesChange = ignoreRowPoliciesChange,
}: {
	objects: DatabaseContextObject[];
	selectionObjects: DatabaseContextObject[];
	databaseAccess: DatabaseContextAccess;
	onChange: (access: DatabaseContextAccess) => void;
	isSearching: boolean;
	search?: string;
	draftPattern: string;
	showDatabaseRoot?: boolean;
	showSelectionSourceLabels?: boolean;
	checkFullySelectedSchemas?: boolean;
	columnSecurity?: ProjectColumnSecurity;
	columnPolicies?: UserGroupColumnPolicies;
	rowSecurity?: ProjectRowSecurity;
	rowPolicies?: UserGroupRowPolicies;
	isColumnSecurityLicensed?: boolean;
	showRowPolicyValidationErrors?: boolean;
	onColumnPoliciesChange?: (policies: UserGroupColumnPolicies) => void;
	onRowPoliciesChange?: (policies: UserGroupRowPolicies) => void;
}) {
	const databases = useMemo(() => groupDatabaseContextObjects(objects), [objects]);
	const restrictedTables = useMemo(
		() => new Map(columnSecurity.tables.map((table) => [columnSecurityTableKey(table), table])),
		[columnSecurity],
	);
	const filteredTables = useMemo(
		() => new Map(rowSecurity.tables.map((table) => [rowSecurityTableKey(table), table])),
		[rowSecurity],
	);
	const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());

	if (databases.length === 0) {
		return null;
	}

	const toggleFolder = (folder: GroupedDatabase | GroupedSchema) => {
		setExpandedKeys((currentKeys) => {
			const nextKeys = new Set(currentKeys);
			if (currentKeys.has(folder.key)) {
				removeExpandedSubtree(nextKeys, folder.key, '\0');
			} else {
				for (const key of getAutoExpandKeys(folder, DATABASE_TREE_EXPANSION_ADAPTER)) {
					nextKeys.add(key);
				}
			}
			return nextKeys;
		});
	};

	return (
		<>
			{databases.flatMap((database) =>
				showDatabaseRoot
					? [
							<DatabaseNode
								key={database.key}
								database={database}
								expandedKeys={expandedKeys}
								isSearching={isSearching}
								onToggle={toggleFolder}
								databaseAccess={databaseAccess}
								onChange={onChange}
								draftPattern={draftPattern}
								selectionObjects={selectionObjects}
								showSelectionSourceLabels={showSelectionSourceLabels}
								checkFullySelectedSchemas={checkFullySelectedSchemas}
								search={search}
								restrictedTables={restrictedTables}
								columnPolicies={columnPolicies}
								filteredTables={filteredTables}
								rowPolicies={rowPolicies}
								isColumnSecurityLicensed={isColumnSecurityLicensed}
								showRowPolicyValidationErrors={showRowPolicyValidationErrors}
								onColumnPoliciesChange={onColumnPoliciesChange}
								onRowPoliciesChange={onRowPoliciesChange}
							/>,
						]
					: database.schemas.map((schema) => (
							<SchemaRow
								key={schema.key}
								schema={schema}
								label={schema.schema}
								depth={0}
								open={isSearching || expandedKeys.has(schema.key)}
								onToggle={() => toggleFolder(schema)}
								databaseAccess={databaseAccess}
								onChange={onChange}
								draftPattern={draftPattern}
								selectionObjects={selectionObjects}
								showSelectionSourceLabels={showSelectionSourceLabels}
								checkFullySelectedSchemas={checkFullySelectedSchemas}
								search={search}
								restrictedTables={restrictedTables}
								columnPolicies={columnPolicies}
								filteredTables={filteredTables}
								rowPolicies={rowPolicies}
								isColumnSecurityLicensed={isColumnSecurityLicensed}
								showRowPolicyValidationErrors={showRowPolicyValidationErrors}
								onColumnPoliciesChange={onColumnPoliciesChange}
								onRowPoliciesChange={onRowPoliciesChange}
							/>
						)),
			)}
		</>
	);
}

export interface GroupedDatabase {
	kind: 'database';
	key: string;
	databaseType: string;
	database: string;
	schemas: GroupedSchema[];
}

export interface GroupedSchema {
	kind: 'schema';
	key: string;
	databaseType: string;
	database: string;
	schema: string;
	tables: DatabaseContextObject[];
}

const DATABASE_TREE_EXPANSION_ADAPTER = {
	getKey: (folder: GroupedDatabase | GroupedSchema) => folder.key,
	getChildren: (folder: GroupedDatabase | GroupedSchema): GroupedSchema[] =>
		folder.kind === 'database' ? folder.schemas : [],
	isFolder: () => true,
};

const TREE_ROW_LAYOUT_CLASS =
	'flex h-8 w-full items-center gap-1 pr-2 text-left text-sm transition-colors hover:bg-muted/50';
const PARTIAL_CHECKBOX_CLASS =
	'data-[state=indeterminate]:bg-primary/15 data-[state=indeterminate]:text-primary/70 data-[state=indeterminate]:shadow-none';

function DatabaseNode({
	database,
	expandedKeys,
	isSearching,
	onToggle,
	databaseAccess,
	onChange,
	draftPattern,
	selectionObjects,
	showSelectionSourceLabels,
	checkFullySelectedSchemas,
	search,
	restrictedTables,
	columnPolicies,
	filteredTables,
	rowPolicies,
	isColumnSecurityLicensed,
	showRowPolicyValidationErrors,
	onColumnPoliciesChange,
	onRowPoliciesChange,
}: {
	database: GroupedDatabase;
	expandedKeys: Set<string>;
	isSearching: boolean;
	onToggle: (folder: GroupedDatabase | GroupedSchema) => void;
	databaseAccess: DatabaseContextAccess;
	onChange: (access: DatabaseContextAccess) => void;
	draftPattern: string;
	selectionObjects: DatabaseContextObject[];
	showSelectionSourceLabels: boolean;
	checkFullySelectedSchemas: boolean;
	search: string;
	restrictedTables: Map<string, SensitiveColumnDefinition>;
	columnPolicies: UserGroupColumnPolicies;
	filteredTables: Map<string, SensitiveTableDefinition>;
	rowPolicies: UserGroupRowPolicies;
	isColumnSecurityLicensed: boolean;
	showRowPolicyValidationErrors: boolean;
	onColumnPoliciesChange: (policies: UserGroupColumnPolicies) => void;
	onRowPoliciesChange: (policies: UserGroupRowPolicies) => void;
}) {
	const { t: translateSettingsText } = useLocale();
	const folderChain = getSingleChildFolderChain(database, DATABASE_TREE_EXPANSION_ADAPTER);
	const compactSchema = folderChain.length === 2 ? folderChain[1] : undefined;

	if (compactSchema?.kind === 'schema') {
		return (
			<SchemaRow
				schema={compactSchema}
				label={formatLocaleText(translateSettingsText, "{0}/{1}", [database.database, compactSchema.schema])}
				databaseType={database.databaseType}
				depth={0}
				open={isSearching || expandedKeys.has(compactSchema.key)}
				onToggle={() => onToggle(compactSchema)}
				databaseAccess={databaseAccess}
				onChange={onChange}
				draftPattern={draftPattern}
				selectionObjects={selectionObjects}
				showSelectionSourceLabels={showSelectionSourceLabels}
				checkFullySelectedSchemas={checkFullySelectedSchemas}
				search={search}
				restrictedTables={restrictedTables}
				columnPolicies={columnPolicies}
				filteredTables={filteredTables}
				rowPolicies={rowPolicies}
				isColumnSecurityLicensed={isColumnSecurityLicensed}
				showRowPolicyValidationErrors={showRowPolicyValidationErrors}
				onColumnPoliciesChange={onColumnPoliciesChange}
				onRowPoliciesChange={onRowPoliciesChange}
			/>
		);
	}

	const open = isSearching || expandedKeys.has(database.key);
	const panelId = `database-${toDomId(database.key)}`;
	const inherited = databaseAccess.mode === 'all';
	const partial =
		!inherited &&
		selectionObjects.some(
			(object) =>
				object.databaseType === database.databaseType &&
				object.database === database.database &&
				isDatabaseContextTableGranted(databaseAccess, object),
		);

	return (
		<li>
			<button
				type='button'
				className={cn(
					'flex h-8 w-full cursor-pointer items-center gap-1.5 pr-2 text-left text-sm transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
					inherited && 'bg-primary/10 text-primary hover:bg-primary/15',
				)}
				style={{ paddingLeft: `${getTreeNodePadding(0)}px` }}
				aria-label={formatLocaleText(translateSettingsText, "{0} {1} database", [open ? translateSettingsText("Collapse") : translateSettingsText("Expand"), database.database])}
				aria-expanded={open}
				aria-controls={panelId}
				onClick={() => onToggle(database)}
			>
				<ChevronRight
					className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')}
				/>
				<FileExplorerIcon
					name={database.database}
					type='directory'
					className={cn(inherited && 'text-primary')}
				/>
				<span className='min-w-0 flex-1 truncate font-medium' title={database.database}>
					{database.database}
				</span>
				{partial && <span className='shrink-0 text-[10px] text-muted-foreground'><LocalizedText text={"Partial"} /></span>}
				<Badge variant='secondary' className='h-5 shrink-0 px-1.5 text-[10px] font-normal'>
					{database.databaseType}
				</Badge>
			</button>
			{open && (
				<ul id={panelId}>
					{database.schemas.map((schema) => (
						<SchemaRow
							key={schema.key}
							schema={schema}
							label={schema.schema}
							depth={1}
							open={isSearching || expandedKeys.has(schema.key)}
							onToggle={() => onToggle(schema)}
							databaseAccess={databaseAccess}
							onChange={onChange}
							draftPattern={draftPattern}
							selectionObjects={selectionObjects}
							showSelectionSourceLabels={showSelectionSourceLabels}
							checkFullySelectedSchemas={checkFullySelectedSchemas}
							search={search}
							restrictedTables={restrictedTables}
							columnPolicies={columnPolicies}
							filteredTables={filteredTables}
							rowPolicies={rowPolicies}
							isColumnSecurityLicensed={isColumnSecurityLicensed}
							showRowPolicyValidationErrors={showRowPolicyValidationErrors}
							onColumnPoliciesChange={onColumnPoliciesChange}
							onRowPoliciesChange={onRowPoliciesChange}
						/>
					))}
				</ul>
			)}
		</li>
	);
}

function SchemaRow({
	schema,
	label,
	databaseType,
	depth,
	open,
	onToggle,
	databaseAccess,
	onChange,
	draftPattern,
	selectionObjects,
	showSelectionSourceLabels,
	checkFullySelectedSchemas,
	search,
	restrictedTables,
	columnPolicies,
	filteredTables,
	rowPolicies,
	isColumnSecurityLicensed,
	showRowPolicyValidationErrors,
	onColumnPoliciesChange,
	onRowPoliciesChange,
}: {
	schema: GroupedSchema;
	label: string;
	databaseType?: string;
	depth: number;
	open: boolean;
	onToggle: () => void;
	databaseAccess: DatabaseContextAccess;
	onChange: (access: DatabaseContextAccess) => void;
	draftPattern: string;
	selectionObjects: DatabaseContextObject[];
	showSelectionSourceLabels: boolean;
	checkFullySelectedSchemas: boolean;
	search: string;
	restrictedTables: Map<string, SensitiveColumnDefinition>;
	columnPolicies: UserGroupColumnPolicies;
	filteredTables: Map<string, SensitiveTableDefinition>;
	rowPolicies: UserGroupRowPolicies;
	isColumnSecurityLicensed: boolean;
	showRowPolicyValidationErrors: boolean;
	onColumnPoliciesChange: (policies: UserGroupColumnPolicies) => void;
	onRowPoliciesChange: (policies: UserGroupRowPolicies) => void;
}) {
	const { t: translateSettingsText } = useLocale();
	const schemaGrant: DatabaseSchemaGrant = {
		kind: 'schema',
		databaseType: schema.databaseType,
		database: schema.database,
		schema: schema.schema,
	};
	const explicitSchema = hasDatabaseContextGrant(databaseAccess, schemaGrant);
	const inherited = databaseAccess.mode === 'all';
	const schemaObjects = selectionObjects.filter((object) => sameSchema(object, schema));
	const fullySelected =
		checkFullySelectedSchemas &&
		schemaObjects.length > 0 &&
		schemaObjects.every((object) => isDatabaseContextTableGranted(databaseAccess, object));
	const selected = inherited || explicitSchema || fullySelected;
	const partial =
		!selected &&
		selectionObjects.some(
			(object) => sameSchema(object, schema) && isDatabaseContextTableGranted(databaseAccess, object),
		);
	const panelId = `schema-${toDomId(schema.key)}`;

	return (
		<li>
			<div
				className={cn(TREE_ROW_LAYOUT_CLASS, selected && 'bg-primary/10 text-primary hover:bg-primary/15')}
				style={{ paddingLeft: `${getTreeNodePadding(depth)}px` }}
			>
				<button
					type='button'
					className='flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
					aria-label={formatLocaleText(translateSettingsText, "{0} {1} folder", [open ? translateSettingsText("Collapse") : translateSettingsText("Expand"), label])}
					aria-expanded={open}
					aria-controls={panelId}
					onClick={onToggle}
				>
					<ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
				</button>
				<Checkbox
					checked={partial ? 'indeterminate' : selected}
					aria-label={formatLocaleText(translateSettingsText, "{0} schema access", [label])}
					disabled={inherited}
					className={cn('disabled:cursor-default', PARTIAL_CHECKBOX_CLASS)}
					onCheckedChange={(checked) =>
						onChange(toggleDatabaseSchemaGrant(databaseAccess, schemaGrant, checked === true))
					}
				/>
				<button
					type='button'
					aria-expanded={open}
					aria-controls={panelId}
					onClick={onToggle}
					className='flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
				>
					<FileExplorerIcon
						name={schema.schema}
						type='directory'
						className={cn(selected && 'text-primary')}
					/>
					<span className='min-w-0 flex-1 truncate' title={label}>
						{label}
					</span>
					{inherited && showSelectionSourceLabels && (
						<span className='shrink-0 text-[10px] text-primary/80'><LocalizedText text={"Inherited"} /></span>
					)}
					{partial && <span className='shrink-0 text-[10px] text-muted-foreground'><LocalizedText text={"Partial"} /></span>}
					{databaseType && (
						<Badge variant='secondary' className='h-5 shrink-0 px-1.5 text-[10px] font-normal'>
							{databaseType}
						</Badge>
					)}
				</button>
			</div>
			{open && (
				<ul id={panelId}>
					{schema.tables.map((object) => (
						<TableRow
							key={databaseContextObjectKey(object)}
							object={object}
							depth={depth + 1}
							databaseAccess={databaseAccess}
							parentSchemaExplicit={explicitSchema}
							onChange={onChange}
							draftPattern={draftPattern}
							showSelectionSourceLabels={showSelectionSourceLabels}
							search={search}
							restrictedTable={restrictedTables.get(columnSecurityTableKey(object))}
							columnPolicies={columnPolicies}
							filteredTable={filteredTables.get(rowSecurityTableKey(object))}
							rowPolicies={rowPolicies}
							isColumnSecurityLicensed={isColumnSecurityLicensed}
							showRowPolicyValidationErrors={showRowPolicyValidationErrors}
							onColumnPoliciesChange={onColumnPoliciesChange}
							onRowPoliciesChange={onRowPoliciesChange}
						/>
					))}
				</ul>
			)}
		</li>
	);
}

function TableRow({
	object,
	depth,
	databaseAccess,
	parentSchemaExplicit,
	onChange,
	draftPattern,
	showSelectionSourceLabels,
	search,
	restrictedTable,
	columnPolicies,
	filteredTable,
	rowPolicies,
	isColumnSecurityLicensed,
	showRowPolicyValidationErrors,
	onColumnPoliciesChange,
	onRowPoliciesChange,
}: {
	object: DatabaseContextObject;
	depth: number;
	databaseAccess: DatabaseContextAccess;
	parentSchemaExplicit: boolean;
	onChange: (access: DatabaseContextAccess) => void;
	draftPattern: string;
	showSelectionSourceLabels: boolean;
	search: string;
	restrictedTable?: SensitiveColumnDefinition;
	columnPolicies: UserGroupColumnPolicies;
	filteredTable?: SensitiveTableDefinition;
	rowPolicies: UserGroupRowPolicies;
	isColumnSecurityLicensed: boolean;
	showRowPolicyValidationErrors: boolean;
	onColumnPoliciesChange: (policies: UserGroupColumnPolicies) => void;
	onRowPoliciesChange: (policies: UserGroupRowPolicies) => void;
}) {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	const [detailsExpanded, setDetailsExpanded] = useState(false);
	const grant: DatabaseTableGrant = { kind: 'table', ...object };
	const patternDerived =
		databaseAccess.mode === 'restricted' &&
		!parentSchemaExplicit &&
		databaseAccess.patterns.some((pattern) => matchesDatabaseContextPattern(pattern, object));
	const inherited = databaseAccess.mode === 'all' || parentSchemaExplicit || patternDerived;
	const selected = inherited || hasDatabaseContextGrant(databaseAccess, grant);
	const previewed = draftPattern.trim().length > 0 && matchesDatabaseContextPattern(draftPattern, object);
	const detailSearch = search.trim().toLocaleLowerCase();
	const hasMatchingDetail =
		detailSearch.length > 0 &&
		(restrictedTable?.restrictedColumns.some((column) => column.toLocaleLowerCase().includes(detailSearch)) ===
			true ||
			filteredTable?.constraintColumns.some((column) => column.toLocaleLowerCase().includes(detailSearch)) ===
				true);
	const hasProtectedData = restrictedTable !== undefined || filteredTable !== undefined;
	const detailsOpen = selected && (detailsExpanded || hasMatchingDetail);
	const detailsPanelId = `data-access-${toDomId(databaseContextObjectKey(object))}`;
	const rowPolicy = filteredTable
		? rowPolicies.policies.find((policy) => rowSecurityTableKey(policy) === rowSecurityTableKey(filteredTable))
		: undefined;
	const columnPolicy = restrictedTable
		? columnPolicies.policies.find(
				(policy) => columnSecurityTableKey(policy) === columnSecurityTableKey(restrictedTable),
			)
		: undefined;
	const visibleSensitiveFields = columnPolicy?.grantedColumns.length ?? 0;

	return (
		<li>
			<div
				className={cn(
					TREE_ROW_LAYOUT_CLASS,
					previewed && !selected && 'bg-primary/5 hover:bg-primary/10',
					selected && 'bg-primary/10 text-primary hover:bg-primary/15',
				)}
				style={{ paddingLeft: `${getTreeNodePadding(depth)}px` }}
			>
				{hasProtectedData && selected ? (
					<button
						type='button'
						className='flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
						aria-label={formatLocaleText(translateSettingsText, "{0} {1} data access", [detailsOpen ? translateSettingsText("Collapse") : translateSettingsText("Expand"), object.table])}
						aria-expanded={detailsOpen}
						aria-controls={detailsPanelId}
						onClick={() => setDetailsExpanded((current) => !current)}
					>
						<ChevronRight className={cn('size-3.5 transition-transform', detailsOpen && 'rotate-90')} />
					</button>
				) : (
					<span className='size-4 shrink-0' />
				)}
				<Checkbox
					checked={selected}
					aria-label={formatLocaleText(translateSettingsText, "{0} table access", [object.table])}
					disabled={inherited}
					title={
						patternDerived
							? t("Allowed by a dynamic pattern. Remove the pattern to revoke access.")
							: undefined
					}
					className='disabled:cursor-default'
					onCheckedChange={(checked) =>
						onChange(toggleDatabaseTableGrant(databaseAccess, grant, checked === true))
					}
				/>
				<FileExplorerIcon name={object.table} type='table' />
				<span className='min-w-0 flex-1 truncate' title={object.table}>
					{object.table}
				</span>
				{hasProtectedData && !selected && (
					<span className='hidden shrink-0 text-[10px] text-muted-foreground sm:inline'><LocalizedText text={"Enable to configure"} /></span>
				)}
				{filteredTable && selected && (
					<span className='hidden shrink-0 text-[10px] text-muted-foreground sm:inline'>
						{rowPolicy?.access === 'full'
							? <LocalizedText text={"All records"} />
							: rowPolicy?.access === 'predicate'
								? <LocalizedText text={"Matching records"} />
								: <LocalizedText text={"No records"} />}
					</span>
				)}
				{restrictedTable && selected && (
					<span className='hidden shrink-0 text-[10px] text-muted-foreground sm:inline'>
						{visibleSensitiveFields}/{restrictedTable.restrictedColumns.length}<LocalizedText text={" sensitive visible"} /></span>
				)}
				{inherited && showSelectionSourceLabels && (
					<span className='shrink-0 text-[10px] text-primary/80'>
						{patternDerived ? <LocalizedText text={"Pattern"} /> : <LocalizedText text={"Inherited"} />}
					</span>
				)}
			</div>
			{detailsOpen && (
				<div id={detailsPanelId} className='flex flex-col gap-4 border-y bg-muted/20 px-3 py-3 sm:ml-8 sm:px-4'>
					{filteredTable && (
						<UserGroupTableRecordAccess
							table={filteredTable}
							policies={rowPolicies}
							isLicensed={isColumnSecurityLicensed}
							showValidationErrors={showRowPolicyValidationErrors}
							onChange={onRowPoliciesChange}
						/>
					)}
					{restrictedTable && (
						<div className={cn('flex flex-col gap-2', filteredTable && 'border-t pt-4')}>
							<div>
								<p className='text-sm font-medium'><LocalizedText text={"Sensitive fields"} /></p>
								<p className='text-xs text-muted-foreground'><LocalizedText text={"Hidden by default. Select fields to make them visible to this group."} /></p>
							</div>
							<UserGroupColumnRows
								table={restrictedTable}
								depth={0}
								policies={columnPolicies}
								isLicensed={isColumnSecurityLicensed}
								onChange={onColumnPoliciesChange}
							/>
						</div>
					)}
				</div>
			)}
		</li>
	);
}

function UnavailableColumnPolicies({
	tables,
	policies,
	isLicensed,
	onChange,
}: {
	tables: SensitiveColumnDefinition[];
	policies: UserGroupColumnPolicies;
	isLicensed: boolean;
	onChange: (policies: UserGroupColumnPolicies) => void;
}) {
	const { t } = useLocale();
	return (
		<section className='flex flex-col gap-2'>
			<div>
				<h3 className='text-sm font-medium'><LocalizedText text={"Sensitive field access"} /></h3>
				<p className='text-xs text-muted-foreground'><LocalizedText text={"These saved grants belong to tables that are not in the latest sync."} /></p>
			</div>
			<div
				className='flex flex-col divide-y rounded-lg border'
				role='region'
				aria-label={t("Unavailable column grants")}
			>
				{tables.map((table) => (
					<div key={columnSecurityTableKey(table)} className='py-2'>
						<p className='break-all px-3 pb-1 text-sm font-medium'>
							{table.database}/{table.schema}/{table.table}
						</p>
						<UserGroupColumnRows
							table={table}
							depth={0}
							policies={policies}
							isLicensed={isLicensed}
							onChange={onChange}
						/>
					</div>
				))}
			</div>
		</section>
	);
}

function UnavailableSelections({
	grants,
	databaseAccess,
	onChange,
}: {
	grants: DatabaseContextGrant[];
	databaseAccess: DatabaseContextAccess;
	onChange: (access: DatabaseContextAccess) => void;
}) {
	const { t: translateSettingsTemplate } = useLocale();
	return (
		<div className='flex flex-col gap-2 border-t pt-4'>
			<div>
				<h3 className='text-sm font-medium'><LocalizedText text={"Unavailable table selections"} /></h3>
				<p className='text-xs text-muted-foreground'><LocalizedText text={"These saved selections are not in the latest sync."} /></p>
			</div>
			<ul className='rounded-lg border'>
				{grants.map((grant) => (
					<li
						key={databaseContextGrantKey(grant)}
						className='flex min-h-11 items-center gap-3 border-b px-3 last:border-b-0'
					>
						<Checkbox
							checked
							aria-label={formatLocaleText(translateSettingsTemplate, "Remove unavailable selection {0}", [formatGrant(grant)])}
							onCheckedChange={(checked) => {
								if (checked !== true) {
									onChange(removeDatabaseContextGrant(databaseAccess, grant));
								}
							}}
						/>
						<span className='min-w-0 break-all text-sm'>{formatGrant(grant)}</span>
					</li>
				))}
			</ul>
		</div>
	);
}

export function toggleDatabaseSchemaGrant(
	access: DatabaseContextAccess,
	schema: DatabaseSchemaGrant,
	checked: boolean,
): DatabaseContextAccess {
	if (access.mode === 'all') {
		return access;
	}
	const remaining = access.grants.filter((grant) => !sameSchema(grant, schema));
	return normalizeDatabaseContextAccess({
		mode: 'restricted',
		strict: access.strict,
		grants: checked ? [...remaining, schema] : remaining,
		patterns: access.patterns,
	});
}

export function toggleDatabaseTableGrant(
	access: DatabaseContextAccess,
	table: DatabaseTableGrant,
	checked: boolean,
): DatabaseContextAccess {
	if (access.mode === 'all' || access.grants.some((grant) => grant.kind === 'schema' && sameSchema(grant, table))) {
		return access;
	}
	const remaining = access.grants.filter(
		(grant) => databaseContextGrantKey(grant) !== databaseContextGrantKey(table),
	);
	return normalizeDatabaseContextAccess({
		mode: 'restricted',
		strict: access.strict,
		grants: checked ? [...remaining, table] : remaining,
		patterns: access.patterns,
	});
}

export function getUnavailableDatabaseContextGrants(
	access: DatabaseContextAccess,
	objects: readonly DatabaseContextObject[],
): DatabaseContextGrant[] {
	if (access.mode === 'all') {
		return [];
	}
	return access.grants.filter((grant) => !objects.some((object) => databaseContextGrantMatchesObject(grant, object)));
}

export function filterDatabaseContextObjects(
	objects: readonly DatabaseContextObject[],
	search: string,
	columnSecurity: ProjectColumnSecurity = EMPTY_PROJECT_COLUMN_SECURITY,
	rowSecurity: ProjectRowSecurity = EMPTY_PROJECT_ROW_SECURITY,
): DatabaseContextObject[] {
	const query = search.trim().toLocaleLowerCase();
	if (!query) {
		return [...objects];
	}
	const restrictedColumnsByTable = new Map(
		columnSecurity.tables.map((table) => [columnSecurityTableKey(table), table.restrictedColumns]),
	);
	const ruleFieldsByTable = new Map(
		rowSecurity.tables.map((table) => [rowSecurityTableKey(table), table.constraintColumns]),
	);
	return objects.filter(
		(object) =>
			[object.databaseType, object.database, object.schema, object.table].some((value) =>
				value.toLocaleLowerCase().includes(query),
			) ||
			restrictedColumnsByTable
				.get(columnSecurityTableKey(object))
				?.some((column) => column.toLocaleLowerCase().includes(query)) === true ||
			ruleFieldsByTable
				.get(rowSecurityTableKey(object))
				?.some((column) => column.toLocaleLowerCase().includes(query)) === true,
	);
}

export function getDatabaseContextTableSelectionSummary(
	access: DatabaseContextAccess,
	objects: readonly DatabaseContextObject[],
): string {
	const selectedTableKeys = new Set(
		objects.filter((object) => isDatabaseContextTableGranted(access, object)).map(databaseContextObjectKey),
	);
	const count = selectedTableKeys.size;
	return `${count} ${count === 1 ? 'table' : 'tables'}`;
}

function removeDatabaseContextGrant(
	access: DatabaseContextAccess,
	grantToRemove: DatabaseContextGrant,
): DatabaseContextAccess {
	if (access.mode === 'all') {
		return access;
	}
	return normalizeDatabaseContextAccess({
		mode: 'restricted',
		strict: access.strict,
		grants: access.grants.filter(
			(grant) => databaseContextGrantKey(grant) !== databaseContextGrantKey(grantToRemove),
		),
		patterns: access.patterns,
	});
}

function hasDatabaseContextGrant(access: DatabaseContextAccess, grantToFind: DatabaseContextGrant): boolean {
	return (
		access.mode === 'restricted' &&
		access.grants.some((grant) => databaseContextGrantKey(grant) === databaseContextGrantKey(grantToFind))
	);
}

export function groupDatabaseContextObjects(objects: DatabaseContextObject[]): GroupedDatabase[] {
	const databases = new Map<
		string,
		{
			kind: 'database';
			key: string;
			databaseType: string;
			database: string;
			schemas: Map<string, GroupedSchema>;
		}
	>();
	for (const object of objects) {
		const databaseKey = [object.databaseType, object.database].join('\0');
		const database = databases.get(databaseKey) ?? {
			kind: 'database' as const,
			key: databaseKey,
			databaseType: object.databaseType,
			database: object.database,
			schemas: new Map<string, GroupedSchema>(),
		};
		const schemaKey = [databaseKey, object.schema].join('\0');
		const schema = database.schemas.get(schemaKey) ?? {
			kind: 'schema' as const,
			key: schemaKey,
			databaseType: object.databaseType,
			database: object.database,
			schema: object.schema,
			tables: [],
		};
		schema.tables.push(object);
		database.schemas.set(schemaKey, schema);
		databases.set(databaseKey, database);
	}
	return [...databases.values()].map((database) => ({
		...database,
		schemas: [...database.schemas.values()],
	}));
}

function databaseContextObjectKey(object: DatabaseContextObject): string {
	return [object.databaseType, object.database, object.schema, object.table].join('\0');
}

function databaseContextGrantKey(grant: DatabaseContextGrant): string {
	return [
		grant.kind,
		grant.databaseType,
		grant.database,
		grant.schema,
		grant.kind === 'table' ? grant.table : '',
	].join('\0');
}

function sameSchema(
	left: Pick<DatabaseContextObject, 'databaseType' | 'database' | 'schema'>,
	right: Pick<DatabaseContextObject, 'databaseType' | 'database' | 'schema'>,
): boolean {
	return left.databaseType === right.databaseType && left.database === right.database && left.schema === right.schema;
}

function databaseContextGrantMatchesObject(grant: DatabaseContextGrant, object: DatabaseContextObject): boolean {
	return sameSchema(grant, object) && (grant.kind === 'schema' || grant.table === object.table);
}

function countPatternMatches(pattern: string, objects: readonly DatabaseContextObject[]): number {
	return new Set(
		objects.filter((object) => matchesDatabaseContextPattern(pattern, object)).map(databaseContextObjectKey),
	).size;
}

function toDomId(value: string): string {
	return encodeURIComponent(value).replaceAll('%', '-');
}

function formatGrant(grant: DatabaseContextGrant): string {
	return [grant.database, grant.schema, grant.kind === 'table' ? grant.table : 'All tables'].join(' / ');
}
