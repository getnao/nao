import type { story } from '@nao/shared/tools';

import { Block, List, ListItem, Span } from '../../lib/markdown';
import { toStoryLibraryVirtualPath } from '../../utils/story-library';
import { CHAT_ARTIFACTS_TAG } from '../ai/chat-artifacts-prompt';
import { REFERENCED_STORY_TAG } from '../ai/referenced-story-prompt';

export type StoryModelOutput = story.Output & {
	/** Set on persisted outputs: the conversation artifacts carry the story's current content. */
	_stale?: boolean;
	/** Set with `_stale`: whether the conversation artifacts hold the story. */
	_inArtifacts?: boolean;
};

export function StoryOutput({ output }: { output: StoryModelOutput }) {
	const storyId = output.story_id ?? output.id;

	if (output.error) {
		return (
			<Block>
				Story error: {output.error}
				{output.build_errors && output.build_errors.length > 0 && (
					<Block>
						<Span>
							Build errors (fix these in /stories/{storyId}/ with the write tool, then publish again):
						</Span>
						<List>
							{output.build_errors.map((buildError) => (
								<ListItem key={buildError}>{buildError}</ListItem>
							))}
						</List>
					</Block>
				)}
			</Block>
		);
	}

	if (output._stale) {
		return (
			<Block>
				Story "{output.title}" ({storyId}) — v{output.version} at the time.{' '}
				{describeCurrentContent(output, storyId)}
			</Block>
		);
	}

	if (output.format === 'custom') {
		return <CustomStoryOutput output={output} storyId={storyId} />;
	}

	const templateWarnings = output.template_warnings ?? [];

	return (
		<Block>
			Story "{output.title}" (v{output.version}) — {storyId}
			<Block>Story version saved. Visual rendering has not been verified by this tool.</Block>
			{output.story_chat_id && <Span>{ANOTHER_CHAT_STORY_NOTE}</Span>}
			{templateWarnings.length > 0 && (
				<Block>
					<Span>
						Story template warnings — fix the referenced SQL with execute_sql (prefer query_id) and/or the
						story tags before considering this story complete:
					</Span>
					<List>
						{templateWarnings.map((warning) => (
							<ListItem key={warning}>{warning}</ListItem>
						))}
					</List>
				</Block>
			)}
			{output.unlinked_tables && (
				<Block>
					<Span>
						{`This story holds ${output.unlinked_tables} Markdown table(s) not linked to a query, so readers cannot see the SQL behind them. If they show query results, offer to replace them with <table query_id="..." /> blocks: reuse a query of this conversation only when its columns clearly match the table, otherwise run execute_sql again and say the numbers may have changed. Keep tables that are not query data.`}
					</Span>
				</Block>
			)}
			{output.board_reports?.map((report, index) => (
				<Block key={index}>
					<Span>
						{`dbt Charts board ${index + 1} — fix any error it reports before considering this story complete:`}
					</Span>
					<Block>{report}</Block>
				</Block>
			))}
			<StoryChecks output={output} />
			<Block>{output.code}</Block>
		</Block>
	);
}

const ANOTHER_CHAT_STORY_NOTE = 'It belongs to another conversation.';

function describeCurrentContent(output: StoryModelOutput, storyId: string): string {
	if (output.story_chat_id) {
		return `It belongs to another conversation: its current content is in its <${REFERENCED_STORY_TAG}> block when the user references it, and under ${toStoryLibraryVirtualPath(storyId)}/.`;
	}
	if (output._inArtifacts) {
		return `Its current content is in the <${CHAT_ARTIFACTS_TAG}> block of the latest user message.`;
	}
	return 'It is no longer part of this conversation.';
}

function CustomStoryOutput({ output, storyId }: { output: StoryModelOutput; storyId: string }) {
	const files = output.files ?? [];
	const state = output.version > 0 ? `published v${output.version}` : 'draft, not published yet';

	return (
		<Block>
			{output.message && <Block>{output.message}</Block>}
			Custom story "{output.title}" ({storyId}) — {state}. Files under /stories/{storyId}/:
			{files.length === 0 ? (
				<Block>(no files yet — add them with the write tool, then "publish")</Block>
			) : (
				<List>
					{files.map((file) => (
						<ListItem key={file}>{file}</ListItem>
					))}
				</List>
			)}
			{output.story_chat_id && <Span>{ANOTHER_CHAT_STORY_NOTE}</Span>}
			<StoryChecks output={output} />
		</Block>
	);
}

function StoryChecks({ output }: { output: StoryModelOutput }) {
	return (
		<>
			{output.render_errors && output.render_errors.length > 0 && (
				<Block>
					<Span>Published story render errors — fix these before considering the story complete:</Span>
					<List>
						{output.render_errors.map((error) => (
							<ListItem key={error}>{error}</ListItem>
						))}
					</List>
				</Block>
			)}
			{output.refresh_errors && output.refresh_errors.length > 0 && (
				<Block>
					<Span>
						Latest story refresh errors — fix the referenced queries before considering the story complete:
					</Span>
					<List>
						{output.refresh_errors.map((error) => (
							<ListItem key={error}>{error}</ListItem>
						))}
					</List>
				</Block>
			)}
		</>
	);
}
