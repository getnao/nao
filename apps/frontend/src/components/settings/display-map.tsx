import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { lazy, Suspense, useEffect, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Plus, Trash2, Upload, X } from 'lucide-react';

import { BOUNDARY_FILE_SIMPLIFY_HINT, MAX_BOUNDARY_FILE_BYTES, validateGeoJson } from '@nao/shared';
import type { CustomBoundarySet, GeoJsonValidationResult, UploadedBoundaryFile } from '@nao/shared';
import type { FeatureCollection } from 'geojson';

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Empty } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SettingsCard } from '@/components/ui/settings-card';
import { SettingsControlRow } from '@/components/ui/settings-toggle-row';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { getActiveProjectId } from '@/lib/active-project';
import { cn, formatBytes } from '@/lib/utils';
import { trpc } from '@/main';

const BoundaryPreviewMap = lazy(() => import('./boundary-preview-map'));

interface SettingsDisplayMapProps {
	isAdmin: boolean;
}

interface PickedBoundaryFile {
	fileName: string;
	size: number;
	result: GeoJsonValidationResult;
}

const GEOJSON_FILE_TYPES = '.geojson,.json,application/geo+json,application/json';

export function SettingsDisplayMap({ isAdmin }: SettingsDisplayMapProps) {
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

	const displayMapEnabled = agentSettings.data?.mapEnabled ?? true;

	const handleDisplayMapChange = (enabled: boolean) => {
		updateAgentSettings.mutate({ mapEnabled: enabled });
	};

	return (
		<SettingsCard
			title={t("Maps")}
			description={t("Allow the agent to render query results on an interactive map (web chat only).")}
		>
			<SettingsControlRow
				id='display-map'
				label={t("Enable maps")}
				description={t("Enables \"points\", \"scatter_bubble\" and \"choropleth\" map types for the agent.")}
				control={
					<Switch
						id='display-map'
						checked={displayMapEnabled}
						onCheckedChange={handleDisplayMapChange}
						disabled={!isAdmin || updateAgentSettings.isPending}
					/>
				}
			/>
			<MapBoundariesLibrary isAdmin={isAdmin} />
		</SettingsCard>
	);
}

function MapBoundariesLibrary({ isAdmin }: { isAdmin: boolean }) {
	const { t } = useLocale();
	const [expandedKey, setExpandedKey] = useState<string | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<CustomBoundarySet | null>(null);

	const { data: boundaries = [], isLoading } = useQuery(trpc.project.getMapBoundaries.queryOptions());

	const deleteMutation = useMutation(
		trpc.project.deleteMapBoundary.mutationOptions({
			onSuccess: (next, _, __, ctx) => {
				ctx.client.setQueryData(trpc.project.getMapBoundaries.queryKey(), next);
			},
		}),
	);

	const toggleExpanded = (key: string) => setExpandedKey((prev) => (prev === key ? null : key));

	const confirmDelete = () => {
		if (deleteTarget) {
			deleteMutation.mutate({ key: deleteTarget.key });
			setDeleteTarget(null);
		}
	};

	return (
		<div className='flex flex-col gap-3'>
			<SettingsControlRow
				label={t("GeoJSON Boundary Library")}
				description={t("Custom boundary sets the agent can use for choropleth maps.")}
				control={
					isAdmin ? (
						<Button variant='secondary' size='sm' onClick={() => toggleExpanded('__new__')}>
							<Plus className='size-4' /><LocalizedText text={"Add"} /></Button>
					) : null
				}
			/>

			{isLoading ? (
				<div className='text-sm text-muted-foreground py-1'><LocalizedText text={"Loading…"} /></div>
			) : (
				<div className='flex flex-col gap-1'>
					{boundaries.length === 0 && expandedKey !== '__new__' && (
						<Empty><LocalizedText text={"No custom boundary sets yet."} /></Empty>
					)}
					{boundaries.map((set) => (
						<BoundarySetItem
							key={set.key}
							set={set}
							isAdmin={isAdmin}
							isExpanded={expandedKey === set.key}
							onToggle={() => toggleExpanded(set.key)}
							onDelete={() => setDeleteTarget(set)}
							onSaved={() => setExpandedKey(null)}
						/>
					))}
					{expandedKey === '__new__' && (
						<BoundaryEditPanel
							editTarget={null}
							onClose={() => setExpandedKey(null)}
							onSaved={() => setExpandedKey(null)}
						/>
					)}
				</div>
			)}

			<AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle><LocalizedText text={"Delete boundary set"} /></AlertDialogTitle>
						<AlertDialogDescription><LocalizedText text={"Remove "} /><strong>{deleteTarget?.label}</strong> ({deleteTarget?.key}<LocalizedText text={") from the library? Maps using this set will no longer display regions."} /></AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel><LocalizedText text={"Cancel"} /></AlertDialogCancel>
						<AlertDialogAction
							className='bg-destructive text-destructive-foreground hover:bg-destructive/90'
							onClick={confirmDelete}
						><LocalizedText text={"Delete"} /></AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

function BoundarySetItem({
	set,
	isAdmin,
	isExpanded,
	onToggle,
	onDelete,
	onSaved,
}: {
	set: CustomBoundarySet;
	isAdmin: boolean;
	isExpanded: boolean;
	onToggle: () => void;
	onDelete: () => void;
	onSaved: () => void;
}) {
	if (!isAdmin) {
		return (
			<div className='flex items-center gap-3 min-w-0 px-1 py-1.5'>
				<span className='min-w-0'>
					<span className='block text-sm font-medium truncate'>{set.label}</span>
					<BoundarySetDetails set={set} />
				</span>
			</div>
		);
	}

	return (
		<div className='rounded-md'>
			<div className='flex items-center justify-between gap-2 pr-1'>
				<button
					type='button'
					onClick={onToggle}
					className='flex flex-1 items-center gap-3 min-w-0 rounded-md px-1 py-1.5 text-left cursor-pointer'
				>
					<span className='flex size-7 items-center justify-center shrink-0 text-muted-foreground'>
						{isExpanded ? <ChevronUp className='size-3.5' /> : <ChevronDown className='size-3.5' />}
					</span>
					<span className='min-w-0'>
						<span className='block text-sm font-medium truncate'>{set.label}</span>
						<BoundarySetDetails set={set} />
					</span>
				</button>
				<Button
					variant='ghost'
					size='icon'
					className='size-7 shrink-0 text-destructive hover:text-destructive'
					onClick={onDelete}
				>
					<Trash2 className='size-3.5' />
				</Button>
			</div>
			{isExpanded && <BoundaryEditPanel editTarget={set} onClose={onToggle} onSaved={onSaved} />}
		</div>
	);
}

function BoundarySetDetails({ set }: { set: CustomBoundarySet }) {
	const details = [set.featureCount != null && `${set.featureCount} features`, set.file?.name].filter(Boolean);
	if (details.length === 0) {
		return null;
	}
	return <span className='block text-xs text-muted-foreground truncate'>{details.join(' · ')}</span>;
}

function BoundaryEditPanel({
	editTarget,
	onClose,
	onSaved,
}: {
	editTarget: CustomBoundarySet | null;
	onClose: () => void;
	onSaved: () => void;
}) {
	const { t } = useLocale();
	const isEdit = editTarget !== null;

	const [url, setUrl] = useState('');
	const [pickedFile, setPickedFile] = useState<PickedBoundaryFile | null>(null);
	const [storedFile, setStoredFile] = useState<UploadedBoundaryFile | undefined>(undefined);
	const [isReadingFile, setIsReadingFile] = useState(false);
	const [label, setLabel] = useState('');
	const [key, setKey] = useState('');
	const [joinProperty, setJoinProperty] = useState('');
	const [regionKeyHint, setRegionKeyHint] = useState('');
	const [propertyKeys, setPropertyKeys] = useState<string[]>([]);
	const [previewGeojson, setPreviewGeojson] = useState<FeatureCollection | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [featureCount, setFeatureCount] = useState<number | undefined>(undefined);

	const { data: uploadLimits } = useQuery(trpc.storage.getUploadLimits.queryOptions());
	const canUpload = uploadLimits?.enabled ?? false;
	const validateMutation = useMutation(trpc.project.validateMapBoundaryUrl.mutationOptions());
	const addMutation = useMutation(
		trpc.project.addMapBoundary.mutationOptions({
			onSuccess: (next, _, __, ctx) => {
				ctx.client.setQueryData(trpc.project.getMapBoundaries.queryKey(), next);
			},
		}),
	);
	const updateMutation = useMutation(
		trpc.project.updateMapBoundary.mutationOptions({
			onSuccess: (next, _, __, ctx) => {
				ctx.client.setQueryData(trpc.project.getMapBoundaries.queryKey(), next);
			},
		}),
	);

	const showPreview = (result: GeoJsonValidationResult) => {
		setPropertyKeys(result.propertyKeys);
		setPreviewGeojson(result.geojson);
		setFeatureCount(result.featureCount);
		setJoinProperty((previous) => pickJoinProperty(previous, result.propertyKeys));
	};

	const clearPreview = () => {
		setLoadError(null);
		setPreviewGeojson(null);
		setPropertyKeys([]);
	};

	const loadPreview = async (targetUrl: string) => {
		if (!targetUrl.trim()) {
			return;
		}
		clearPreview();
		try {
			const result = await validateMutation.mutateAsync({ url: targetUrl });
			showPreview({ ...result, geojson: result.geojson as FeatureCollection });
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : 'Failed to load GeoJSON.');
		}
	};

	const loadFile = async (file: File) => {
		clearPreview();
		setPickedFile(null);
		if (file.size > MAX_BOUNDARY_FILE_BYTES) {
			setLoadError(
				`${file.name} is larger than the ${formatBytes(MAX_BOUNDARY_FILE_BYTES)} limit. ${BOUNDARY_FILE_SIMPLIFY_HINT}`,
			);
			return;
		}
		setIsReadingFile(true);
		try {
			const result = validateGeoJson(JSON.parse(await file.text()));
			setPickedFile({ fileName: file.name, size: file.size, result });
			showPreview(result);
		} catch (err) {
			setLoadError(err instanceof SyntaxError ? `${file.name} is not valid JSON.` : describeError(err));
		} finally {
			setIsReadingFile(false);
		}
	};

	const loadStoredFile = async (boundaryKey: string) => {
		clearPreview();
		setIsReadingFile(true);
		try {
			const response = await fetch(`/api/map-boundaries/${getActiveProjectId()}/${boundaryKey}`, {
				cache: 'no-store',
			});
			if (!response.ok) {
				throw new Error('The uploaded GeoJSON could not be loaded.');
			}
			showPreview(validateGeoJson(await response.json()));
		} catch (err) {
			setLoadError(describeError(err));
		} finally {
			setIsReadingFile(false);
		}
	};

	const changeUrl = (value: string) => {
		setUrl(value);
		if (!value.trim()) {
			clearPreview();
		}
	};

	const removeFile = () => {
		setPickedFile(null);
		setStoredFile(undefined);
		clearPreview();
	};

	useEffect(() => {
		setPickedFile(null);
		setSaveError(null);
		setStoredFile(editTarget?.file);
		if (editTarget) {
			setUrl(editTarget.url ?? '');
			setLabel(editTarget.label);
			setKey(editTarget.key);
			setJoinProperty(editTarget.joinProperty);
			setRegionKeyHint(editTarget.regionKeyHint);
			setFeatureCount(editTarget.featureCount);
			setPropertyKeys([]);
			if (editTarget.file) {
				loadStoredFile(editTarget.key);
			} else {
				loadPreview(editTarget.url ?? '');
			}
		} else {
			setUrl('');
			setLabel('');
			setKey('');
			setJoinProperty('');
			setRegionKeyHint('');
			setFeatureCount(undefined);
			setPropertyKeys([]);
			setPreviewGeojson(null);
			setLoadError(null);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [editTarget]);

	const hasUrl = url.trim() !== '';
	const hasFile = pickedFile !== null || storedFile !== undefined;
	const hasSource = hasUrl ? isEdit || previewGeojson !== null : hasFile;
	const canSave =
		hasSource &&
		!isReadingFile &&
		label.trim() !== '' &&
		key.trim() !== '' &&
		joinProperty !== '' &&
		regionKeyHint.trim() !== '';

	const handleSave = async () => {
		if (!canSave) {
			return;
		}
		const source = hasUrl
			? { url }
			: pickedFile && { upload: { fileName: pickedFile.fileName, geojson: pickedFile.result.geojson } };
		setSaveError(null);
		try {
			if (isEdit) {
				const newKey = key !== editTarget.key ? key : undefined;
				await updateMutation.mutateAsync({
					key: editTarget.key,
					newKey,
					label,
					joinProperty,
					regionKeyHint,
					featureCount,
					...source,
				});
			} else {
				await addMutation.mutateAsync({ key, label, joinProperty, regionKeyHint, featureCount, ...source });
			}
			onSaved();
		} catch (err) {
			setSaveError(describeError(err));
		}
	};

	const isSaving = addMutation.isPending || updateMutation.isPending;
	const isLoadingPreview = validateMutation.isPending || isReadingFile;
	const isFilePickerDisabled = isReadingFile || !canUpload;
	const fileSummary = pickedFile
		? `${pickedFile.fileName} · ${formatBytes(pickedFile.size)}`
		: storedFile && `${storedFile.name} · ${formatBytes(storedFile.size)}`;
	const previewSummary = featureCount != null && propertyKeys.length > 1 && (
		<p className='text-xs text-muted-foreground'>
			{featureCount}<LocalizedText text={" features · "} />{propertyKeys.length}<LocalizedText text={" properties"} /></p>
	);

	return (
		<div
			className={cn(
				'px-4 pb-4 pt-2 flex flex-col gap-4 border rounded-md',
				editTarget ? 'bg-muted/30' : 'border-dashed',
			)}
		>
			<Field
				label={t("GeoJSON source")}
				hint={
					canUpload
						? `Upload a .geojson or .json file up to ${formatBytes(MAX_BOUNDARY_FILE_BYTES)}, kept in permanent storage, or paste a public URL.`
						: 'Uploading a file needs permanent storage, which is turned off on this instance.'
				}
			>
				<div className='flex items-center gap-3'>
					{!hasUrl && (
						<Button variant='secondary' asChild>
							<label
								aria-disabled={isFilePickerDisabled}
								className={cn(
									'cursor-pointer shrink-0',
									isFilePickerDisabled && 'pointer-events-none opacity-50',
								)}
							>
								<Upload className='size-4' />
								{fileSummary ? <LocalizedText text={"Replace file"} /> : <LocalizedText text={"Upload file"} />}
								<input
									type='file'
									accept={GEOJSON_FILE_TYPES}
									className='sr-only'
									disabled={isFilePickerDisabled}
									onChange={(event) => {
										const file = event.target.files?.[0];
										if (file) {
											loadFile(file);
										}
										event.target.value = '';
									}}
								/>
							</label>
						</Button>
					)}
					{fileSummary ? (
						<span className='text-sm text-muted-foreground truncate min-w-0 flex-1'>{fileSummary}</span>
					) : (
						<>
							{!hasUrl && (
								<span
									className={cn('text-xs text-muted-foreground shrink-0', !canUpload && 'opacity-50')}
								>
									<LocalizedText text={"or "} /></span>
							)}
							<Input
								value={url}
								onChange={(e) => changeUrl(e.target.value)}
								onBlur={() => loadPreview(url)}
								placeholder={t("https://example.com/regions.geojson")}
								disabled={validateMutation.isPending}
							/>
						</>
					)}
					{(fileSummary || hasUrl) && (
						<Button
							variant='ghost'
							size='sm'
							className='shrink-0'
							onClick={fileSummary ? removeFile : () => changeUrl('')}
							disabled={isReadingFile || validateMutation.isPending}
						>
							<X className='size-3.5' /><LocalizedText text={"Remove"} /></Button>
					)}
				</div>
				{loadError && <p className='text-xs text-destructive'>{loadError}</p>}
				{isLoadingPreview && <p className='text-xs text-muted-foreground'><LocalizedText text={"Loading…"} /></p>}
				{previewSummary}
			</Field>

			{previewGeojson && (
				<Field label={t("Preview")}>
					<Suspense fallback={<div className='h-48 w-full rounded-md border' />}>
						<BoundaryPreviewMap geojson={previewGeojson} />
					</Suspense>
				</Field>
			)}

			<Field label={t("Label")}>
				<Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("French postal codes")} />
			</Field>

			<Field
				label={t("Key")}
				hint={
					<><LocalizedText text={"Lowercase letters, digits and underscores only. This is the value the agent passes in"} />{' '}
						<code className='font-mono'><LocalizedText text={"region_boundaries"} /></code>.
					</>
				}
			>
				<Input
					value={key}
					onChange={(e) => setKey(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))}
					placeholder={t("french_postal_codes")}
					className='font-mono'
				/>
			</Field>

			<Field
				label={t("Join property")}
				hint={
					<><LocalizedText text={"The GeoJSON feature property whose value must match the SQL"} />{' '}
						<code className='font-mono'><LocalizedText text={"region_key"} /></code><LocalizedText text={" column."} /></>
				}
			>
				<Select value={joinProperty} onValueChange={setJoinProperty} disabled={propertyKeys.length === 0}>
					<SelectTrigger>
						<SelectValue placeholder={t("Load the GeoJSON to see available properties…")} />
					</SelectTrigger>
					<SelectContent>
						{propertyKeys.map((prop) => (
							<SelectItem key={prop} value={prop}>
								{prop}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</Field>

			<Field
				label={t("Region key hint")}
				hint={
					<><LocalizedText text={"Explains to the agent what values to produce in the"} />{' '}
						<code className='font-mono'><LocalizedText text={"region_key"} /></code><LocalizedText text={" column, so it writes the right SQL."} /></>
				}
			>
				<Textarea
					value={regionKeyHint}
					onChange={(e) => setRegionKeyHint(e.target.value)}
					placeholder={t("5-digit French postal code (e.g. 75001 for Paris 1st)")}
					rows={2}
				/>
			</Field>

			{saveError && <p className='text-xs text-destructive'>{saveError}</p>}

			<div className='flex justify-end gap-2'>
				<Button variant='ghost' size='sm' onClick={onClose} disabled={isSaving}><LocalizedText text={"Cancel"} /></Button>
				<Button size='sm' onClick={handleSave} disabled={!canSave || isSaving}>
					{isSaving ? <LocalizedText text={"Saving…"} /> : isEdit ? <LocalizedText text={"Save changes"} /> : <LocalizedText text={"Add to library"} />}
				</Button>
			</div>
		</div>
	);
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** A join property missing from the new GeoJSON would silently match no region, so it is only kept when still present. */
function pickJoinProperty(previous: string, propertyKeys: string[]): string {
	if (previous && propertyKeys.includes(previous)) {
		return previous;
	}
	return propertyKeys.length === 1 ? propertyKeys[0] : '';
}

function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
	return (
		<div className='flex flex-col gap-1.5'>
			<p className='text-sm font-medium'>{label}</p>
			{children}
			{hint && <p className='text-xs text-muted-foreground'>{hint}</p>}
		</div>
	);
}
