import { useMemo } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { SqlAssist } from '@/components/sql-editor/sql-code-editor';

import { useEffectiveUserGroupFeatures } from '@/hooks/use-effective-user-group-features';
import { usePermissions } from '@/hooks/use-permissions';
import { trpc } from '@/main';

const CATALOG_STALE_TIME_MS = 5 * 60 * 1000;

/** The SQL editor opens to the members who can send messages and whose groups grant it. */
export function useCanUseSqlEditor(): boolean {
	const { canSendMessages } = usePermissions();
	const { sqlEditorEnabled } = useEffectiveUserGroupFeatures();
	return canSendMessages && sqlEditorEnabled;
}

/** The tables the member can query and the connections they run on, loaded once the editor is theirs to use. */
export function useSqlEditorCatalog(isEnabled = true) {
	const canUseSqlEditor = useCanUseSqlEditor();
	return useQuery({
		...trpc.sql.editorCatalog.queryOptions(),
		enabled: isEnabled && canUseSqlEditor,
		staleTime: CATALOG_STALE_TIME_MS,
	});
}

/**
 * Autocomplete and AI writing for a SQL editor on the connection `databaseId`, with the tables of that connection.
 * Undefined for members without the SQL editor and for a database it does not serve, like the local DuckDB.
 */
export function useSqlAssist(databaseId: string | undefined, isEnabled = true): SqlAssist | undefined {
	const catalog = useSqlEditorCatalog(isEnabled).data;
	const { mutateAsync: writeQuery } = useMutation(trpc.sql.writeEditorQuery.mutationOptions());

	return useMemo(() => {
		const connectionId = databaseId ?? (catalog?.databases.length === 1 ? catalog.databases[0].id : undefined);
		if (!catalog?.databases.some((database) => database.id === connectionId)) {
			return undefined;
		}
		return {
			tables: catalog.tables.filter((table) => table.databaseId === connectionId),
			write: async (request) => (await writeQuery({ ...request, databaseId: connectionId })).sql,
		};
	}, [catalog, databaseId, writeQuery]);
}
