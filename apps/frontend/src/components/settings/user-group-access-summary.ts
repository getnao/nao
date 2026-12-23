import type { DatabaseContextObject } from '@/components/settings/user-group-context-access';
import type { UserGroupEditorGroup } from '@/components/settings/user-group-editor';
import type { FileTreeCatalogEntry } from '@/components/settings/user-group-file-tree-access';
import { getDatabaseContextTableSelectionSummary } from '@/components/settings/user-group-context-access';
import {
	DOCS_TREE_LABELS,
	getFileTreeSelectionSummary,
	PROJECT_FILES_TREE_LABELS,
} from '@/components/settings/user-group-file-tree-access';

export type UserGroupCatalogState = 'loading' | 'error' | 'ready';

export function getUserGroupAccessSummary(
	group: UserGroupEditorGroup,
	contextObjects: DatabaseContextObject[],
	docsEntries: FileTreeCatalogEntry[],
	filesEntries: FileTreeCatalogEntry[],
	catalogStates: {
		database: UserGroupCatalogState;
		docs: UserGroupCatalogState;
		files: UserGroupCatalogState;
	} = { database: 'ready', docs: 'ready', files: 'ready' },
): string {
	const featureCount = group.featureGrants.length;
	const featureSummary =
		featureCount === 0 ? 'No features' : `${featureCount} ${featureCount === 1 ? 'feature' : 'features'}`;
	const tableSummary =
		catalogStates.database === 'loading'
			? 'Loading tables...'
			: catalogStates.database === 'error'
				? 'Tables unavailable'
				: group.databaseAccess.mode === 'all'
					? 'All tables'
					: getDatabaseContextTableSelectionSummary(group.databaseAccess, contextObjects);
	const docsSummary =
		catalogStates.docs === 'loading'
			? 'Loading docs...'
			: catalogStates.docs === 'error'
				? 'Docs unavailable'
				: group.docsAccess.mode === 'all'
					? 'All docs'
					: getFileTreeSelectionSummary(DOCS_TREE_LABELS, group.docsAccess, docsEntries);
	const filesSummary =
		catalogStates.files === 'loading'
			? 'Loading files...'
			: catalogStates.files === 'error'
				? 'Files unavailable'
				: group.filesAccess.mode === 'all'
					? 'All files'
					: getFileTreeSelectionSummary(PROJECT_FILES_TREE_LABELS, group.filesAccess, filesEntries);

	return `${featureSummary} · ${tableSummary === '0 tables' ? 'No tables' : tableSummary} · ${
		group.databaseAccess.strict ? 'Strict' : 'Not strict'
	} · ${docsSummary.startsWith('0 docs') ? 'No docs' : docsSummary} · ${
		filesSummary.startsWith('0 files') ? 'No files' : filesSummary
	}`;
}
