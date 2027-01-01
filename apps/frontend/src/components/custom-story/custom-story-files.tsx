import { isHtmlStoryEntry, STORY_APP_ENTRY_CANDIDATES } from '@nao/shared/story-app';
import { useQueries, useQuery } from '@tanstack/react-query';
import { AlertTriangle, File, Lock } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useDefaultLayout } from 'react-resizable-panels';

import type { CustomStoryFileSummary } from '@/components/custom-story/custom-story-body';
import type { CustomStoryFileSource } from '@/components/custom-story/story-data-options';
import type { CustomStoryFileEdits } from '@/components/custom-story/use-custom-story-file-edits';
import type { CodeSelection } from '@/stores/ask-bar';
import { fileOptions } from '@/components/custom-story/story-data-options';
import { buildStoryFileTree, findContentMatches } from '@/components/custom-story/story-file-tree';
import {
	isStoryKitPath,
	STORY_KIT_FILE_PATHS,
	storyKitFileQueryOptions,
} from '@/components/custom-story/story-kit-sources';
import { FixInChatButton } from '@/components/fix-in-chat-button';
import { FileExplorerIcon } from '@/components/settings/file-explorer-icon';
import { FileSourceEditor } from '@/components/settings/file-source-editor';
import { FileTree } from '@/components/settings/file-tree';
import { ResizablePanel, ResizablePanelGroup, ResizableSeparator } from '@/components/ui/resizable';
import { Spinner } from '@/components/ui/spinner';
import { useCodeRevealFollower } from '@/hooks/use-code-reveal';
import { useDebouncedValue } from '@/hooks/use-debounced-value';

interface CustomStoryFilesProps {
	source: CustomStoryFileSource;
	versionNumber: number;
	files: CustomStoryFileSummary[];
	edits?: CustomStoryFileEdits;
	editable?: boolean;
	onAskAboutCode?: (filePath: string, selection: CodeSelection) => void;
}

const MIN_CONTENT_SEARCH_LENGTH = 2;

/** Explorer over the files of the viewed version; editable by the owner on the latest version. */
export function CustomStoryFiles({
	source,
	versionNumber,
	files,
	edits,
	editable = false,
	onAskAboutCode,
}: CustomStoryFilesProps) {
	const [selectedPath, setSelectedPath] = useState<string | null>(() => defaultFilePath(files));
	useCodeRevealFollower(source.storySlug, ({ filePath }) => {
		if (filePath && (isStoryKitPath(filePath) || files.some((file) => file.path === filePath))) {
			setSelectedPath(filePath);
		}
	});
	const [search, setSearch] = useState('');
	const [isContentSearchEnabled, setIsContentSearchEnabled] = useState(false);
	const debouncedSearch = useDebouncedValue(search.trim(), 250);
	const entries = useMemo(
		() => buildStoryFileTree([...files.map((file) => file.path), ...STORY_KIT_FILE_PATHS], isStoryKitPath),
		[files],
	);
	const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: 'custom-story-files', storage: localStorage });

	const isKitFileSelected = isStoryKitPath(selectedPath);
	const selectedStoryFile = useQuery({
		...fileOptions(source, selectedPath ?? '', versionNumber),
		enabled: selectedPath !== null && !isKitFileSelected,
	});
	const selectedKitFile = useQuery({
		...storyKitFileQueryOptions(selectedPath ?? ''),
		enabled: isKitFileSelected,
	});
	const selectedFile = isKitFileSelected ? selectedKitFile : selectedStoryFile;
	const shouldSearchContent = isContentSearchEnabled && debouncedSearch.length >= MIN_CONTENT_SEARCH_LENGTH;
	const searchedFiles = useQueries({
		queries: [
			...files.map((file) => ({
				...fileOptions(source, file.path, versionNumber),
				enabled: shouldSearchContent,
			})),
			...STORY_KIT_FILE_PATHS.map((path) => ({
				...storyKitFileQueryOptions(path),
				enabled: shouldSearchContent,
			})),
		],
	});
	const isContentSearchPending = shouldSearchContent && searchedFiles.some((query) => query.isPending);
	const contentMatches = useMemo(() => {
		if (!shouldSearchContent) {
			return new Map();
		}
		const loaded = searchedFiles.flatMap((query) => (query.data ? [query.data] : []));
		return findContentMatches(loaded, debouncedSearch);
	}, [debouncedSearch, searchedFiles, shouldSearchContent]);

	return (
		<div className='flex h-full flex-col'>
			<ResizablePanelGroup
				orientation='horizontal'
				className='min-h-0 flex-1'
				defaultLayout={defaultLayout ?? { tree: 1.2, viewer: 3 }}
				onLayoutChanged={onLayoutChanged}
			>
				<ResizablePanel id='tree' minSize={140}>
					<div className='h-full overflow-hidden bg-card'>
						<FileTree
							entries={entries}
							selectedPath={selectedPath}
							onSelectFile={setSelectedPath}
							search={search}
							onSearchChange={setSearch}
							isContentSearchEnabled={isContentSearchEnabled}
							onContentSearchEnabledChange={setIsContentSearchEnabled}
							contentMatches={contentMatches}
							isContentSearchPending={isContentSearchPending}
							contentSearchFailed={shouldSearchContent && searchedFiles.some((query) => query.isError)}
							contentSearchTruncated={false}
						/>
					</div>
				</ResizablePanel>
				<ResizableSeparator />
				<ResizablePanel id='viewer' minSize={220}>
					<div className='h-full bg-background'>
						<StoryFileContent
							path={selectedPath}
							storySlug={source.storySlug}
							file={selectedFile.data}
							isLoading={selectedFile.isLoading}
							error={selectedFile.error}
							searchQuery={shouldSearchContent ? debouncedSearch : ''}
							editable={editable && !isKitFileSelected && !edits?.isSaving}
							draft={selectedPath ? edits?.drafts[selectedPath] : undefined}
							onChange={edits?.setDraft ?? noopDraftChange}
							onAskAboutCode={onAskAboutCode}
						/>
					</div>
				</ResizablePanel>
			</ResizablePanelGroup>
		</div>
	);
}

interface StoryFileContentProps {
	path: string | null;
	storySlug: string;
	file: (CustomStoryFileSummary & { content: string }) | undefined;
	isLoading: boolean;
	error: { message: string } | null;
	searchQuery: string;
	editable: boolean;
	draft: string | undefined;
	onChange: (path: string, content: string, original: string) => void;
	onAskAboutCode?: (filePath: string, selection: CodeSelection) => void;
}

function StoryFileContent({
	path,
	storySlug,
	file,
	isLoading,
	error,
	searchQuery,
	editable,
	draft,
	onChange,
	onAskAboutCode,
}: StoryFileContentProps) {
	if (!path) {
		return (
			<div className='flex h-full flex-col items-center justify-center gap-2 text-muted-foreground'>
				<File className='size-10 opacity-20' />
				<p className='text-sm'>Select a file to view its contents</p>
			</div>
		);
	}
	if (isLoading) {
		return (
			<div className='flex h-full items-center justify-center'>
				<Spinner />
			</div>
		);
	}
	if (error || !file) {
		return (
			<div className='flex h-full items-center justify-center text-sm text-muted-foreground'>
				{error?.message ?? 'Failed to load file'}
			</div>
		);
	}

	const fileName = file.path.split('/').pop() ?? file.path;
	const isKitFile = isStoryKitPath(file.path);
	return (
		<div className='flex h-full flex-col'>
			<div className='flex shrink-0 items-start gap-2 border-b border-border bg-muted/30 px-4 py-1.5 text-sm text-muted-foreground'>
				<FileExplorerIcon name={fileName} type='file' />
				<div className='min-w-0 flex-1'>
					<div className='flex min-w-0 items-baseline gap-2'>
						<span className='min-w-0 truncate font-mono leading-4'>{fileName}</span>
						<span className='shrink-0 whitespace-nowrap text-xs tabular-nums'>
							{formatFileSize(file.size)}
						</span>
						{isKitFile && <ReadOnlyBadge />}
					</div>
					<span className='block truncate text-xs leading-4 opacity-60'>{file.path}</span>
				</div>
			</div>
			{isKitFile && (
				<p className='shrink-0 border-b bg-muted/20 px-4 py-2 text-xs text-muted-foreground'>
					The story kit is shared by every custom story, so its files can't be edited here. To change how a
					block looks or behaves, ask the agent, or build your own component in the story's files.
				</p>
			)}
			<div className='min-h-0 flex-1'>
				<FileSourceEditor
					key={file.path}
					filePath={file.path}
					storySlug={storySlug}
					value={draft ?? file.content}
					searchQuery={searchQuery}
					readOnly={!editable}
					onChange={(content) => onChange(file.path, content, file.content)}
					onAskAboutCode={onAskAboutCode && ((selection) => onAskAboutCode(file.path, selection))}
				/>
			</div>
		</div>
	);
}

function ReadOnlyBadge() {
	return (
		<span className='flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium'>
			<Lock className='size-2.5' />
			Read-only
		</span>
	);
}

function defaultFilePath(files: CustomStoryFileSummary[]): string | null {
	const paths = files.map((file) => file.path);
	return (
		STORY_APP_ENTRY_CANDIDATES.find((candidate) => paths.includes(candidate)) ??
		paths.find((path) => !path.includes('/') && isHtmlStoryEntry(path)) ??
		paths[0] ??
		null
	);
}

function formatFileSize(bytes: number): string {
	return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
}

function noopDraftChange(_path: string, _content: string, _original: string) {}

export function StoryBuildErrors({ errors, fixMessage }: { errors: string[]; fixMessage: string }) {
	return (
		<div className='rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200'>
			<div className='flex items-center justify-between gap-3'>
				<div className='flex min-w-0 items-center gap-1.5 font-medium'>
					<AlertTriangle className='size-3.5 shrink-0' />
					<span className='truncate'>
						{errors.length} build {errors.length === 1 ? 'error' : 'errors'}
					</span>
				</div>
				<FixInChatButton message={fixMessage} className='h-7 shrink-0 gap-1.5 rounded-full' />
			</div>
			<ul className='mt-2 flex max-h-40 flex-col gap-2 overflow-auto'>
				{errors.map((error) => (
					<StoryBuildErrorItem key={error} error={error} />
				))}
			</ul>
		</div>
	);
}

function StoryBuildErrorItem({ error }: { error: string }) {
	const [header, ...excerptLines] = error.split('\n');
	const separator = header.indexOf(' — ');
	const location = separator === -1 ? null : header.slice(0, separator);
	const message = separator === -1 ? header : header.slice(separator + 3);
	const excerpt = excerptLines.join('\n').trim();

	return (
		<li className='flex flex-col gap-1'>
			<p className='break-words'>
				{location && <span className='mr-1.5 font-mono opacity-70'>{location}</span>}
				{message}
			</p>
			{excerpt && (
				<pre className='overflow-x-auto rounded bg-red-100/70 px-2 py-1 font-mono text-[11px] dark:bg-red-900/30'>
					{excerpt}
				</pre>
			)}
		</li>
	);
}

export function buildFixMessage(storySlug: string, buildErrors: string[], drafts: Record<string, string>): string {
	const editedFiles = Object.entries(drafts).flatMap(([path, content]) => [
		'',
		`/stories/${storySlug}/${path}:`,
		'```',
		content,
		'```',
	]);
	return [
		`I edited the files of the custom story "${storySlug}" but it does not build:`,
		...buildErrors.map((error) => `- ${error}`),
		...(editedFiles.length > 0 ? ['', 'These are my edited files:', ...editedFiles] : []),
		'',
		`Please apply my edits under /stories/${storySlug}/, fix the build errors while keeping my changes, and publish the story again.`,
	].join('\n');
}
