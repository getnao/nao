import { useMemo } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { extractStoryReferenceIds, toStoryReferenceMentionId } from '@nao/shared';
import type { MentionOption } from 'prompt-mentions';
import type { ChatArtifacts } from '@/lib/chat-artifacts';
import type {
	DatabaseObject,
	ReferenceableStory,
	ReferenceMentionMenu,
	StoryFolder,
	StoryFolderItem,
} from '@/lib/reference-mention-menu';
import { useAgentMessagesSelector } from '@/contexts/agent.provider';
import { useChatId } from '@/hooks/use-chat-id';
import { useActiveProjectId } from '@/lib/active-project';
import { areChatArtifactsEqual, collectChatArtifacts } from '@/lib/chat-artifacts';
import { buildReferenceMentionMenu, QUICK_PICK_COUNT, toStoryReferenceOption } from '@/lib/reference-mention-menu';
import { trpc } from '@/main';

const NO_STORIES: ReferenceableStory[] = [];
const NO_FOLDERS: StoryFolder[] = [];
const NO_FOLDER_ITEMS: StoryFolderItem[] = [];
const NO_DATABASE_OBJECTS: DatabaseObject[] = [];
const NO_CHAT_ARTIFACTS = collectChatArtifacts([]);
const EMPTY_REFERENCE_MENU: ReferenceMentionMenu = {
	browseOptions: [],
	searchOptions: [],
	origins: new Map(),
};

/** Which objects of the current chat are offered: its files only where picking one attaches it. */
type ChatObjectsFilter = 'none' | 'withoutFiles' | 'all';

type ReferenceFilter = { excludeCurrentChat?: boolean; enabled?: boolean; chatObjects?: ChatObjectsFilter };

/** The stories, story folders, tables, schemas and objects of the current chat the user can mention with @. */
export function useReferenceMentionMenu(filter: ReferenceFilter = {}): ReferenceMentionMenu {
	const enabled = filter.enabled ?? true;
	const { stories } = useReferenceableStories(filter);
	const mostViewedStories = useMostViewedStories(filter);
	const { data: folders = NO_FOLDERS } = useQuery({
		...trpc.storyFolder.listTree.queryOptions({ archived: false }),
		enabled,
	});
	const { data: folderItems = NO_FOLDER_ITEMS } = useQuery({
		...trpc.storyFolder.listItems.queryOptions(),
		enabled,
	});
	const databaseObjects = useProjectDatabaseObjects(enabled);
	const chatArtifacts = useChatArtifacts(enabled, filter.chatObjects ?? 'withoutFiles');
	return useMemo(
		() =>
			enabled
				? buildReferenceMentionMenu({
						stories,
						mostViewedStories,
						folders,
						folderItems,
						databaseObjects,
						chatArtifacts,
					})
				: EMPTY_REFERENCE_MENU,
		[enabled, stories, mostViewedStories, folders, folderItems, databaseObjects, chatArtifacts],
	);
}

/** Pinned and certified first. */
export function useReferenceableStories(filter: ReferenceFilter = {}): {
	stories: ReferenceableStory[];
	isLoaded: boolean;
} {
	const enabled = filter.enabled ?? true;
	const { data: allStories = NO_STORIES, isSuccess } = useQuery({
		...trpc.story.listReferenceable.queryOptions(),
		enabled,
	});
	return { stories: useFilteredStories(enabled ? allStories : NO_STORIES, filter), isLoaded: enabled && isSuccess };
}

/** Labels mentions in sent messages whose story is no longer referenceable, e.g. archived since, resolving them one by one. */
export function useMentionedStoryOptions(text: string, knownOptions: MentionOption[], enabled = true): MentionOption[] {
	const missingStoryIds = useMemo(() => {
		if (!enabled) {
			return [];
		}
		const knownIds = new Set(knownOptions.map((option) => option.id));
		return extractStoryReferenceIds(text).filter((storyId) => !knownIds.has(toStoryReferenceMentionId(storyId)));
	}, [text, knownOptions, enabled]);
	return useQueries({
		queries: missingStoryIds.map((storyId) => ({ ...trpc.story.resolve.queryOptions({ storyId }), retry: false })),
		combine: toResolvedStoryOptions,
	});
}

function useProjectDatabaseObjects(enabled: boolean): DatabaseObject[] {
	const activeProjectId = useActiveProjectId();
	const project = useQuery({ ...trpc.project.getCurrent.queryOptions(), enabled });
	const projectId = project.data?.id;
	const hasProject = enabled && projectId != null && (!activeProjectId || activeProjectId === projectId);
	const databaseObjectsQuery = useQuery({
		...trpc.project.getDatabaseObjects.queryOptions(),
		enabled: hasProject,
	});
	return hasProject && !databaseObjectsQuery.isFetching && databaseObjectsQuery.data
		? databaseObjectsQuery.data
		: NO_DATABASE_OBJECTS;
}

function useMostViewedStories(filter: ReferenceFilter): ReferenceableStory[] {
	const enabled = filter.enabled ?? true;
	const { data: mostViewedStories = NO_STORIES } = useQuery({
		...trpc.story.listMostViewed.queryOptions({ limit: QUICK_PICK_COUNT }),
		enabled,
	});
	return useFilteredStories(enabled ? mostViewedStories : NO_STORIES, filter);
}

function useFilteredStories(
	stories: ReferenceableStory[],
	{ excludeCurrentChat = false }: ReferenceFilter,
): ReferenceableStory[] {
	const chatId = useChatId();
	return useMemo(
		() => stories.filter((story) => !excludeCurrentChat || !chatId || story.chatId !== chatId),
		[stories, chatId, excludeCurrentChat],
	);
}

function useChatArtifacts(enabled: boolean, chatObjects: ChatObjectsFilter): ChatArtifacts {
	const chatArtifacts = useAgentMessagesSelector(
		enabled && chatObjects !== 'none' ? collectChatArtifacts : selectNoChatArtifacts,
		areChatArtifactsEqual,
	);
	return useMemo(
		() => (chatObjects === 'all' ? chatArtifacts : { ...chatArtifacts, files: [] }),
		[chatArtifacts, chatObjects],
	);
}

function selectNoChatArtifacts(): ChatArtifacts {
	return NO_CHAT_ARTIFACTS;
}

function toResolvedStoryOptions(results: { data?: { storyId: string; title: string } }[]): MentionOption[] {
	return results.flatMap(({ data }) => (data ? [toStoryReferenceOption(data)] : []));
}
