import { findMarkdownImageSources, isHostReadStoryImage } from '@nao/shared/story-image';
import { getGridClass, getGridTemplateColumns } from '@nao/shared/story-segments';
import { useQuery } from '@tanstack/react-query';
import { createContext, Fragment, memo, useContext, useMemo } from 'react';
import { defaultRehypePlugins, defaultUrlTransform, Streamdown } from 'streamdown';
import type { CustomStoryViewerAccess } from '@nao/shared/story-app';
import type { ParsedChartBlock, ParsedMapBlock, ParsedTableBlock, Segment } from '@nao/shared/story-segments';
import type { StreamdownProps, UrlTransform } from 'streamdown';
import type { StoryLinkAccess } from '@/components/custom-story/story-data-options';

import { MarkdownTable } from '@/components/chat-messages/markdown-table';
import { StoryTableFrame } from '@/components/story-block';
import { StoryGridProvider } from '@/contexts/story-grid';
import { markdownPlugins } from '@/lib/markdown';
import { markdownLinkSafety } from '@/components/external-link-dialog';
import { trpc } from '@/main';

type RehypePlugin = NonNullable<StreamdownProps['rehypePlugins']>[number];

const HOST_READ_IMAGE_PROTOCOLS = ['gs', 's3', 'attachment'];
const STORY_IMAGE_STALE_TIME_MS = 5 * 60 * 1000;

const StoryImagesContext = createContext<StoryImagesSource>({ storyId: null, isSharedStory: false });

const markdownComponents = {
	table: ({ node, className }: any) => (
		<StoryTableFrame>
			<MarkdownTable node={node} className={className} />
		</StoryTableFrame>
	),
};

/** Streamdown only keeps http(s) images, so the attached and bucket images nao reads for the viewer are let through. */
const storyImageMarkdown = {
	components: { ...markdownComponents, img: StoryMarkdownImage },
	rehypePlugins: allowHostReadImages(defaultRehypePlugins),
	urlTransform: keepHostReadImageSources,
};

/**
 * A story opened through its share, its embed, a guest invite or a public link reads its images through that share,
 * token or link, which a viewer outside the project holds. A read-only chat reads them through the chat's share or
 * replay.
 */
interface StoryImagesSource {
	storyId: string | null;
	isSharedStory: boolean;
	embedToken?: string;
	linkAccess?: StoryLinkAccess;
	viewer?: { access: CustomStoryViewerAccess; storySlug: string };
}

interface SegmentRendererProps {
	segments: Segment[];
	storyId?: string | null;
	isSharedStory?: boolean;
	embedToken?: string;
	linkAccess?: StoryLinkAccess;
	viewerAccess?: CustomStoryViewerAccess | null;
	storySlug?: string;
	versionKey?: string | number;
	isStreaming?: boolean;
	renderChart: (chart: ParsedChartBlock, key: number) => React.ReactNode;
	renderTable: (table: ParsedTableBlock, key: number) => React.ReactNode;
	renderMap: (map: ParsedMapBlock, key: number) => React.ReactNode;
}

export const SegmentList = memo(function SegmentList({
	segments,
	storyId = null,
	isSharedStory = false,
	embedToken,
	linkAccess,
	viewerAccess,
	storySlug,
	versionKey,
	isStreaming = false,
	renderChart,
	renderTable,
	renderMap,
}: SegmentRendererProps) {
	const blockOccurrences = new Map<string, number>();
	const images = useMemo(
		() => ({
			storyId,
			isSharedStory,
			embedToken,
			linkAccess,
			viewer: viewerAccess && storySlug ? { access: viewerAccess, storySlug } : undefined,
		}),
		[storyId, isSharedStory, embedToken, linkAccess, viewerAccess, storySlug],
	);

	return (
		<StoryImagesContext.Provider value={images}>
			{segments.map((segment, i) => {
				const key = getSegmentKey(segment, i, blockOccurrences, versionKey);
				switch (segment.type) {
					case 'markdown':
						return (
							<MarkdownSegment
								key={key}
								content={segment.content}
								isStreaming={isStreaming && i === segments.length - 1}
							/>
						);
					case 'chart':
						return <Fragment key={key}>{renderChart(segment.chart, i)}</Fragment>;
					case 'table':
						return <Fragment key={key}>{renderTable(segment.table, i)}</Fragment>;
					case 'map':
						return <Fragment key={key}>{renderMap(segment.map, i)}</Fragment>;
					case 'filter':
						return null;
					case 'grid':
						return (
							<StoryGrid
								key={key}
								cols={segment.cols}
								widths={segment.widths}
								children={segment.children}
								renderChart={renderChart}
								renderTable={renderTable}
								renderMap={renderMap}
							/>
						);
				}
			})}
		</StoryImagesContext.Provider>
	);
});

const MarkdownSegment = memo(function MarkdownSegment({
	content,
	isStreaming = false,
}: {
	content: string;
	isStreaming?: boolean;
}) {
	const showsHostReadImages = findMarkdownImageSources(content).some(isHostReadStoryImage);
	return (
		<Streamdown
			linkSafety={markdownLinkSafety}
			mode={isStreaming ? 'streaming' : 'static'}
			plugins={markdownPlugins}
			components={markdownComponents}
			{...(showsHostReadImages && storyImageMarkdown)}
		>
			{content}
		</Streamdown>
	);
});

function StoryMarkdownImage({ src, alt }: React.ComponentProps<'img'>) {
	const images = useContext(StoryImagesContext);
	const canReadImages = images.storyId !== null || images.viewer !== undefined;
	const source = typeof src === 'string' ? src : '';
	const isHostRead = isHostReadStoryImage(source);
	const { data, isError } = useQuery({
		...storyImageOptions(images, source),
		enabled: canReadImages && isHostRead,
		staleTime: STORY_IMAGE_STALE_TIME_MS,
	});
	const image = data?.[source];

	if (!isHostRead || (image && 'dataUri' in image)) {
		return (
			<img
				src={image && 'dataUri' in image ? image.dataUri : source}
				alt={alt}
				className='max-w-full rounded-lg'
			/>
		);
	}
	if (!canReadImages || isError || image) {
		return (
			<span className='text-muted-foreground text-xs italic' title={image?.error}>
				Image not available
			</span>
		);
	}
	return (
		<span
			aria-busy='true'
			aria-label={alt}
			className='block h-48 w-full max-w-md animate-pulse rounded-lg bg-muted'
		/>
	);
}

function storyImageOptions(
	{ storyId, isSharedStory, embedToken, linkAccess, viewer }: StoryImagesSource,
	source: string,
) {
	if (viewer) {
		return trpc.customStoryViewer.getImages.queryOptions({ ...viewer, sources: [source] });
	}
	if (linkAccess) {
		return trpc.storyGuest.getStoryImages.queryOptions({ ...linkAccess, sources: [source] });
	}
	const input = { storyId: storyId ?? '', sources: [source] };
	if (embedToken) {
		return trpc.embed.getStoryImages.queryOptions({ ...input, token: embedToken });
	}
	return isSharedStory
		? trpc.storyShare.getCustomStoryImages.queryOptions(input)
		: trpc.story.getStoryImages.queryOptions(input);
}

function allowHostReadImages(plugins: Record<string, RehypePlugin>): RehypePlugin[] {
	const [sanitize, schema] = plugins.sanitize as [RehypePlugin, { protocols: Record<string, string[]> }];
	const protocols = { ...schema.protocols, src: [...schema.protocols.src, ...HOST_READ_IMAGE_PROTOCOLS] };
	return Object.values({ ...plugins, sanitize: [sanitize, { ...schema, protocols }] as RehypePlugin });
}

function keepHostReadImageSources(url: string, key: string, node: Parameters<UrlTransform>[2]) {
	return key === 'src' && isHostReadStoryImage(url) ? url : defaultUrlTransform(url, key, node);
}

const StoryGrid = memo(function StoryGrid({
	cols,
	widths,
	children,
	renderChart,
	renderTable,
	renderMap,
}: {
	cols: number;
	widths: number[] | null;
	children: Segment[];
	renderChart: (chart: ParsedChartBlock, key: number) => React.ReactNode;
	renderTable: (table: ParsedTableBlock, key: number) => React.ReactNode;
	renderMap: (map: ParsedMapBlock, key: number) => React.ReactNode;
}) {
	const blockOccurrences = new Map<string, number>();

	return (
		<StoryGridLayout cols={cols} widths={widths}>
			{children.map((segment, i) => (
				<StoryGridProvider key={getSegmentKey(segment, i, blockOccurrences)}>
					<div className='min-w-0'>
						{segment.type === 'markdown' ? (
							<MarkdownSegment content={segment.content} />
						) : segment.type === 'chart' ? (
							renderChart(segment.chart, i)
						) : segment.type === 'table' ? (
							renderTable(segment.table, i)
						) : segment.type === 'map' ? (
							renderMap(segment.map, i)
						) : segment.type === 'grid' ? (
							<StoryGrid
								cols={segment.cols}
								widths={segment.widths}
								children={segment.children}
								renderChart={renderChart}
								renderTable={renderTable}
								renderMap={renderMap}
							/>
						) : null}
					</div>
				</StoryGridProvider>
			))}
		</StoryGridLayout>
	);
});

/** The responsive columns of a story grid, shared by rendered grids and their loading placeholders. */
export function StoryGridLayout({
	cols,
	widths,
	children,
}: {
	cols: number;
	widths: number[] | null;
	children: React.ReactNode;
}) {
	return (
		<div className='@container'>
			<div
				className={
					widths !== null
						? 'grid grid-cols-1 gap-4 @lg:[grid-template-columns:var(--nao-grid-cols)]'
						: `grid ${getGridClass(cols)} gap-4`
				}
				{...(widths !== null
					? { style: { ['--nao-grid-cols' as string]: getGridTemplateColumns(widths) } }
					: {})}
			>
				{children}
			</div>
		</div>
	);
}

function getSegmentKey(
	segment: Segment,
	index: number,
	blockOccurrences: Map<string, number>,
	versionKey?: string | number,
): string {
	const blockIdentity = getBlockIdentity(segment, blockOccurrences);
	const segmentIdentity = blockIdentity ?? `index:${index}`;
	return versionKey != null ? `${versionKey}:${segmentIdentity}` : segmentIdentity;
}

function getBlockIdentity(segment: Segment, blockOccurrences: Map<string, number>): string | null {
	const rawTag =
		segment.type === 'chart'
			? segment.chart.rawTag
			: segment.type === 'table'
				? segment.table.rawTag
				: segment.type === 'map'
					? segment.map.rawTag
					: undefined;
	if (!rawTag || (segment.type !== 'chart' && segment.type !== 'table' && segment.type !== 'map')) {
		return null;
	}

	const sourceKey = `${segment.type}:${rawTag}`;
	const occurrence = blockOccurrences.get(sourceKey) ?? 0;
	blockOccurrences.set(sourceKey, occurrence + 1);
	return `block:${sourceKey}:${occurrence}`;
}
