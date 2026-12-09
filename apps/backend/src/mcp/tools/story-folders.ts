import type { McpServer } from '@modelcontextprotocol/server';
import { SHARED_WITH_ME_FOLDER_ID } from '@nao/shared';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import * as storyFolderQueries from '../../queries/story-folder.queries';
import { type FolderContext, getViewer, moveStoryForUser } from '../../services/story-folder-move.service';
import type { McpContext, ToolResult } from '../logging';
import { jsonToolResult, registerMcpTool } from './register-mcp-tool';

const LIST_STORY_FOLDERS_DESCRIPTION =
	'List the story folders the user can see, with who sees the stories filed in each one.\n\n' +
	'USE WHEN: the user wants to file a story in a folder ("save it in the Marketing folder"), or you ask them ' +
	'where to save a new story: find the folder here, then pass its `id` as `folder_id` to `create_story`, or to ' +
	'`move_story` for an existing story. The first entry is Home, the top level of the stories page.';

const MOVE_STORY_DESCRIPTION =
	'Move a story to one of the folders from `list_story_folders`, Home included, like moving it in nao.\n\n' +
	'Moving a story changes who can see it: a `team` folder shares it with its teams, Home and `project` folders ' +
	'with the whole project, and a `private` folder removes the project and the previous folder teams. People and ' +
	'groups the story was shared with directly keep their access outside Home and `project` folders, so never say ' +
	'that a story is visible only to its owner. Tell the user where the story is now and who can see it, in the ' +
	'words of the nao UI (folder names, Home), never with ids or parameters.\n' +
	'Only the owner of the story or an admin can move it.';

const STORY_FOLDER_SCHEMA = z.object({
	id: z
		.string()
		.nullable()
		.describe('Folder UUID to pass as `folder_id` to `create_story` or `move_story`, null for Home.'),
	name: z.string().describe('Folder name.'),
	parentId: z
		.string()
		.nullable()
		.describe('UUID of the parent folder, null for Home and the folders directly in it.'),
	access: z
		.enum(['private', 'team', 'project'])
		.describe(
			'Who the folder shares its stories with: nobody beyond their owner, the members of `teams`, or the whole ' +
				'project. People a story was shared with directly keep their access.',
		),
	teams: z.array(z.string()).describe('Names of the teams that see the folder, when `access` is `team`.'),
});

type StoryFolderListItem = z.infer<typeof STORY_FOLDER_SCHEMA>;

const HOME_FOLDER: StoryFolderListItem = { id: null, name: 'Home', parentId: null, access: 'project', teams: [] };

export function registerStoryFolderTools(server: McpServer, ctx: McpContext): void {
	const folderContext = toFolderContext(ctx);

	registerMcpTool(server, ctx, {
		name: 'list_story_folders',
		title: 'List Story Folders',
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
		description: LIST_STORY_FOLDERS_DESCRIPTION,
		inputSchema: {},
		outputSchema: {
			folders: z.array(STORY_FOLDER_SCHEMA).describe('Home, then the folders the user can see, sorted by name.'),
		},
		handler: async () => {
			const { folders } = await listStoryFolders(folderContext);
			return jsonToolResult({ folders });
		},
	});

	registerMcpTool(server, ctx, {
		name: 'move_story',
		title: 'Move Story',
		annotations: {
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: true,
			openWorldHint: false,
		},
		description: MOVE_STORY_DESCRIPTION,
		inputSchema: {
			story_id: z
				.string()
				.describe('Story UUID (from `list_stories.id` or `ask_nao.stories[].id`). Not the slug.'),
			folder_id: z
				.string()
				.nullable()
				.describe('Folder UUID from `list_story_folders`, or null for Home (shared with the whole project).'),
		},
		outputSchema: {
			id: z.string().describe('Story UUID that was moved.'),
			folderId: z.string().nullable().describe('UUID of the folder the story is now in, or null for Home.'),
		},
		errorMessage: (error) => (error instanceof TRPCError ? error.message : 'move_story failed. Please try again.'),
		handler: async ({ story_id, folder_id }) => {
			await moveStoryForUser(story_id, folder_id, folderContext);
			return jsonToolResult({ id: story_id, folderId: folder_id });
		},
	});
}

export function toFolderContext(ctx: McpContext): FolderContext {
	return { user: { id: ctx.userId }, project: { id: ctx.projectId }, userRole: ctx.role };
}

/** Agents skip asking where to save a story before creating it, so the result asks it once the story exists. */
export async function withFolderChoice(result: ToolResult, ctx: McpContext): Promise<ToolResult> {
	if (result.isError) {
		return result;
	}
	const { privateRootId, folders } = await listStoryFolders(toFolderContext(ctx));
	const otherFolders = folders.filter((folder) => folder.id !== privateRootId).map(describeFolderChoice);
	const text =
		'The story is saved in My private folder, so only the user can see it. Tell them, then ask whether they ' +
		'want it in another folder, naming the folders, never their ids. If they pick one, call `move_story` with ' +
		`its \`folder_id\`:\n${otherFolders.join('\n')}`;
	return { ...result, content: [...result.content, { type: 'text', text }] };
}

async function listStoryFolders(folderContext: FolderContext) {
	const { user, project } = folderContext;
	const privateRootId = await storyFolderQueries.ensurePrivateRoot(user.id, project.id);
	const tree = await storyFolderQueries.listFolderTree(await getViewer(folderContext), project.id);
	return { privateRootId, folders: [HOME_FOLDER, ...tree.filter(isStoryFolder).map(toStoryFolderListItem)] };
}

function describeFolderChoice(folder: StoryFolderListItem): string {
	const folderId = folder.id === null ? 'null' : `"${folder.id}"`;
	return `- ${folder.name} (${describeFolderAudience(folder)}): folder_id ${folderId}`;
}

function describeFolderAudience(folder: StoryFolderListItem): string {
	if (folder.access === 'team') {
		return `shared with ${folder.teams.join(', ')}`;
	}
	return folder.access === 'project' ? 'shared with the whole project' : 'only the user';
}

function isStoryFolder(folder: storyFolderQueries.FolderTreeEntry): folder is storyFolderQueries.StoryFolderWithCount {
	return folder.id !== SHARED_WITH_ME_FOLDER_ID;
}

function toStoryFolderListItem(folder: storyFolderQueries.StoryFolderWithCount): StoryFolderListItem {
	return {
		id: folder.id,
		name: folder.name,
		parentId: folder.parentId,
		access: resolveFolderAccess(folder),
		teams: folder.teamGroupNames,
	};
}

function resolveFolderAccess(folder: storyFolderQueries.StoryFolderWithCount): StoryFolderListItem['access'] {
	if (folder.visibility === 'private') {
		return 'private';
	}
	return folder.teamGroupIds.length > 0 ? 'team' : 'project';
}
