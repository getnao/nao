import type { DocsContextAccess, FilesContextAccess } from '@nao/shared';
import { describe, expect, it } from 'vitest';

import {
	assertProjectContextPathRenderAllowed,
	isProjectContextPathAllowed,
	isProjectContextPathRenderAllowed,
} from '../../src/services/project-context-path-access.service';

type PathAccessContext = Parameters<typeof isProjectContextPathAllowed>[0];
type PathKind = Parameters<typeof isProjectContextPathAllowed>[3];

const ALLOWED_TABLE_COLUMNS = '/databases/type=postgres/database=app/schema=public/table=allowed/columns.md';
const DENIED_TABLE_COLUMNS = '/databases/type=postgres/database=app/schema=public/table=denied/columns.md';

describe('project context path access', () => {
	it('allows unaffected project paths and an unlicensed docs bypass', () => {
		const context = pathAccessContext();
		expect(isPathAllowed(context, '/RULES.md', 'file')).toBe(true);
		expect(isPathAllowed(context, '/docs/anything.md', 'file')).toBe(true);
		expect(isProjectContextPathAllowed(context, '/alias.sql', '/models/orders.sql', 'file')).toBe(true);
	});

	it('allows granted docs files and required ancestors while hiding siblings', () => {
		const context = docsContext({ mode: 'restricted', grants: [{ kind: 'file', path: 'legal/terms.md' }] });
		expect(isPathAllowed(context, '/docs', 'directory')).toBe(true);
		expect(isPathAllowed(context, '/docs/legal', 'directory')).toBe(true);
		expect(isPathAllowed(context, '/docs/legal/terms.md', 'file')).toBe(true);
		expect(isPathAllowed(context, '/docs/legal/private.md', 'file')).toBe(false);
		expect(isPathAllowed(context, '/docs/finance', 'directory')).toBe(false);
	});

	it('rejects traversal and symlink aliases when lexical and canonical docs paths differ', () => {
		const context = docsContext({ mode: 'all' });
		expect(isProjectContextPathAllowed(context, '/docs/link.md', '/RULES.md', 'file')).toBe(false);
		expect(isProjectContextPathAllowed(context, '/alias.md', '/docs/real.md', 'file')).toBe(false);
		expect(isProjectContextPathAllowed(context, '/docs/../RULES.md', '/RULES.md', 'file')).toBe(false);
	});

	it('rejects malformed paths without blocking genuine non-docs paths', () => {
		const context = pathAccessContext();
		expect(isPathAllowed(context, '/notes\u0000.md', 'file')).toBe(false);
		expect(isPathAllowed(context, '/notes\\private.md', 'file')).toBe(false);
		expect(isPathAllowed(context, '/notes.md', 'file')).toBe(true);
	});

	it('hides nao_config.yaml wherever it lives and however it is addressed', () => {
		const context = pathAccessContext();
		expect(isPathAllowed(context, '/nao_config.yaml', 'file')).toBe(false);
		expect(isProjectContextPathAllowed(context, 'nao_config.yaml', '/nao_config.yaml', 'file')).toBe(false);
		expect(isPathAllowed(context, '/NAO_CONFIG.YAML', 'file')).toBe(false);
		expect(isProjectContextPathAllowed(context, '/alias.yaml', '/nao_config.yaml', 'file')).toBe(false);
		expect(isPathAllowed(context, '/repos/other/nao_config.yaml', 'file')).toBe(false);
		expect(isPathAllowed(context, '/nao_config.yaml.md', 'file')).toBe(true);
	});

	it('treats nested docs grant paths as relative to the outer docs root', () => {
		const context = docsContext({ mode: 'restricted', grants: [{ kind: 'folder', path: 'docs' }] });
		expect(isPathAllowed(context, '/docs/docs/nested.md', 'file')).toBe(true);
		expect(isPathAllowed(context, '/docs/other.md', 'file')).toBe(false);
	});

	it('composes docs and warehouse policies', () => {
		const context = pathAccessContext({
			warehouseTableAccess: {
				enforced: true,
				strict: true,
				tables: [{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'allowed' }],
			},
			docsContextAccess: { enforced: true, access: { mode: 'all' } },
		});
		expect(isPathAllowed(context, ALLOWED_TABLE_COLUMNS, 'file')).toBe(true);
		expect(isPathAllowed(context, DENIED_TABLE_COLUMNS, 'file')).toBe(false);
	});

	it('allows synthesized columns while blocking raw restricted table artifacts', () => {
		const context = pathAccessContext({
			warehouseColumnSecurity: {
				enforced: true,
				tables: [
					{
						databaseType: 'postgres',
						database: 'app',
						schema: 'public',
						table: 'orders',
						restrictedColumns: ['cost'],
						access: 'restricted',
						deniedColumns: ['cost'],
					},
				],
			},
		});
		const tablePath = '/databases/type=postgres/database=app/schema=public/table=orders';

		expect(
			isProjectContextPathRenderAllowed(context, `${tablePath}/columns.md`, `${tablePath}/columns.md`, 'file'),
		).toBe(true);
		expect(
			isProjectContextPathRenderAllowed(
				context,
				`${tablePath}/notes/columns.md`,
				`${tablePath}/notes/columns.md`,
				'file',
			),
		).toBe(false);
		expect(isPathAllowed(context, `${tablePath}/preview.md`, 'file')).toBe(false);
		expect(isPathAllowed(context, `${tablePath}/columns.md`, 'file')).toBe(false);
	});

	describe('refusal message when tables are restricted', () => {
		const schemaPath = '/databases/type=postgres/database=app/schema=public';
		const context = pathAccessContext({
			warehouseTableAccess: {
				enforced: true,
				strict: false,
				tables: [{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'allowed' }],
			},
		});
		const assertReadable = (requested: string, canonical = requested) =>
			assertProjectContextPathRenderAllowed(context, requested, canonical, 'file');

		it.each(['/databases/context.md', `${schemaPath}/context.md`, `${schemaPath}/notes/context.md`])(
			'points the misplaced file %s to docs/',
			(path) => {
				expect(() => assertReadable(path)).toThrow(`Can't read '${path}'`);
				expect(() => assertReadable(path)).toThrow('move it to docs/');
			},
		);

		it.each([
			['a table that is not granted', DENIED_TABLE_COLUMNS, DENIED_TABLE_COLUMNS],
			[
				'a generated semantic view',
				`${schemaPath}/semantic_view=sales/definition.md`,
				`${schemaPath}/semantic_view=sales/definition.md`,
			],
			['the project config', '/databases/nao_config.yaml', '/databases/nao_config.yaml'],
			['a misplaced link to a table that is not granted', `${schemaPath}/link.md`, DENIED_TABLE_COLUMNS],
			['a link from outside databases/', '/docs/link.md', `${schemaPath}/context.md`],
		])('keeps access denied for %s', (_, requested, canonical) => {
			expect(() => assertReadable(requested, canonical)).toThrow(`Access denied: ${requested}`);
		});

		it('still reads granted tables, and misplaced files when tables are not restricted', () => {
			expect(() => assertReadable(ALLOWED_TABLE_COLUMNS)).not.toThrow();
			expect(isPathAllowed(pathAccessContext(), `${schemaPath}/context.md`, 'file')).toBe(true);
		});
	});
});

describe('project file access', () => {
	it('allows every non-docs path, including symlinks within the project, when the group is not restricted on files', () => {
		const context = filesContext({ mode: 'all' });
		expect(isPathAllowed(context, '/', 'directory')).toBe(true);
		expect(isPathAllowed(context, '/models/orders.sql', 'file')).toBe(true);
		expect(isProjectContextPathAllowed(context, '/models/link.sql', '/shared/orders.sql', 'file')).toBe(true);
		expect(isProjectContextPathAllowed(context, '/models/link.md', '/docs/real.md', 'file')).toBe(false);
	});

	it('authorizes granted files and folders while hiding siblings', () => {
		const context = filesContext({
			mode: 'restricted',
			grants: [
				{ kind: 'folder', path: 'models' },
				{ kind: 'file', path: 'README.md' },
			],
		});
		expect(isPathAllowed(context, '/', 'directory')).toBe(true);
		expect(isPathAllowed(context, '/models', 'directory')).toBe(true);
		expect(isPathAllowed(context, '/models/orders.sql', 'file')).toBe(true);
		expect(isPathAllowed(context, '/README.md', 'file')).toBe(true);
		expect(isPathAllowed(context, '/secrets.env', 'file')).toBe(false);
		expect(isPathAllowed(context, '/scripts', 'directory')).toBe(false);
	});

	it('lets granted files be reached through their ancestor folders only', () => {
		const context = filesContext({
			mode: 'restricted',
			grants: [{ kind: 'file', path: 'models/marts/orders.sql' }],
		});
		expect(isPathAllowed(context, '/models', 'directory')).toBe(true);
		expect(isPathAllowed(context, '/models/marts', 'directory')).toBe(true);
		expect(isPathAllowed(context, '/models/marts/orders.sql', 'file')).toBe(true);
		expect(isPathAllowed(context, '/models/staging', 'directory')).toBe(false);
		expect(isPathAllowed(context, '/models/marts/customers.sql', 'file')).toBe(false);
	});

	it('keeps the project root listable when no project file is granted, since docs and databases live under it', () => {
		const context = filesContext({ mode: 'restricted', grants: [] });
		expect(isPathAllowed(context, '/', 'directory')).toBe(true);
		expect(isProjectContextPathAllowed(context, '', '/', 'directory')).toBe(true);
		expect(isPathAllowed(context, '/', 'file')).toBe(false);
		expect(isPathAllowed(context, '/notes.md', 'file')).toBe(false);
		expect(isPathAllowed(context, '/models', 'directory')).toBe(false);
	});

	it('keeps docs and project files as independent policies', () => {
		const docsOnly = pathAccessContext({
			docsContextAccess: { enforced: true, access: { mode: 'all' } },
			filesContextAccess: { enforced: true, access: { mode: 'restricted', grants: [] } },
		});
		expect(isPathAllowed(docsOnly, '/docs/handbook/leave.md', 'file')).toBe(true);
		expect(isPathAllowed(docsOnly, '/RULES.md', 'file')).toBe(false);

		const filesOnly = pathAccessContext({
			docsContextAccess: { enforced: true, access: { mode: 'restricted', grants: [] } },
			filesContextAccess: { enforced: true, access: { mode: 'all' } },
		});
		expect(isPathAllowed(filesOnly, '/RULES.md', 'file')).toBe(true);
		expect(isPathAllowed(filesOnly, '/docs/handbook/leave.md', 'file')).toBe(false);
	});

	it('leaves warehouse context files to the warehouse policy', () => {
		const context = filesContext({ mode: 'restricted', grants: [] });
		expect(isPathAllowed(context, ALLOWED_TABLE_COLUMNS, 'file')).toBe(true);
	});

	it('rejects project file traversal and cross-root retargeting', () => {
		const context = filesContext({ mode: 'restricted', grants: [{ kind: 'folder', path: 'models' }] });
		expect(isProjectContextPathAllowed(context, '/models/../secrets.env', '/secrets.env', 'file')).toBe(false);
		expect(isProjectContextPathAllowed(context, '/models/orders.sql', '/secrets.env', 'file')).toBe(false);
		expect(isProjectContextPathAllowed(context, '/RULES.md', '/docs/real.md', 'file')).toBe(false);
		expect(isPathAllowed(context, '/models/orders.sql', 'file')).toBe(true);
	});

	it('hides mcp.json from every user while keeping the tool specs reachable', () => {
		const context = pathAccessContext();
		const allowed = (requested: string, canonical = requested) =>
			isProjectContextPathAllowed(context, requested, canonical, 'file');

		expect(allowed('/agent/mcps/mcp.json')).toBe(false);
		expect(allowed('/Agent/MCPS/MCP.json')).toBe(false);
		expect(allowed('/agent/./mcps/mcp.json', '/agent/mcps/mcp.json')).toBe(false);
		expect(allowed('/notes/servers.json', '/agent/mcps/mcp.json')).toBe(false);
		expect(allowed('/agent/mcps/github/search.json')).toBe(true);
		expect(isPathAllowed(context, '/agent/mcps', 'directory')).toBe(true);
	});

	it('hides the MCP tool specs that the user groups do not grant', () => {
		const context = pathAccessContext({
			mcpAccess: {
				mode: 'restricted',
				grants: [
					{ kind: 'server', server: 'linear' },
					{ kind: 'tool', server: 'github', tool: 'list/issues' },
				],
			},
		});
		const allowed = (virtualPath: string, kind: PathKind = 'file') => isPathAllowed(context, virtualPath, kind);

		expect(allowed('/agent/mcps', 'directory')).toBe(true);
		expect(allowed('/agent/mcps/mcp.json')).toBe(false);
		expect(allowed('/agent/mcps/linear', 'directory')).toBe(true);
		expect(allowed('/agent/mcps/linear/search.json')).toBe(true);
		expect(allowed('/agent/mcps/github', 'directory')).toBe(true);
		expect(allowed('/agent/mcps/github/list%2Fissues.json')).toBe(true);
		expect(allowed('/agent/mcps/github/create_issue.json')).toBe(false);
		expect(allowed('/agent/mcps/github/nested', 'directory')).toBe(false);
		expect(allowed('/agent/mcps/linear/nested', 'directory')).toBe(false);
		expect(allowed('/agent/mcps/linear/nested/search.json')).toBe(false);
		expect(allowed('/agent/mcps/notes.md')).toBe(false);
		expect(allowed('/agent/mcps/notion', 'directory')).toBe(false);
		expect(allowed('/agent/mcps/notion/search.json')).toBe(false);
		expect(allowed('/Agent/MCPS/notion/search.json')).toBe(false);
		expect(isProjectContextPathAllowed(context, '/models/x.json', '/agent/mcps/notion/search.json', 'file')).toBe(
			false,
		);
	});

	it('hides the skill files that the user groups do not grant', () => {
		const context = pathAccessContext({
			skillsAccess: {
				mode: 'restricted',
				skills: ['revenue'],
				grantedFiles: ['agent/skills/revenue-playbook.md'],
			},
		});
		const allowed = (virtualPath: string, kind: PathKind = 'file') => isPathAllowed(context, virtualPath, kind);

		expect(allowed('/agent/skills', 'directory')).toBe(true);
		expect(allowed('/agent/skills/revenue-playbook.md')).toBe(true);
		expect(allowed('/agent/skills/churn.md')).toBe(false);
		expect(allowed('/Agent/Skills/churn.md')).toBe(false);
		expect(allowed('/agent/skills/nested', 'directory')).toBe(false);
		expect(allowed('/agent/skills/./churn.md')).toBe(false);
		expect(allowed('/RULES.md')).toBe(true);
		expect(isProjectContextPathAllowed(context, '/notes/alias.md', '/agent/skills/churn.md', 'file')).toBe(false);
		expect(isPathAllowed({ ...context, skillsAccess: { mode: 'all' } }, '/agent/skills/churn.md', 'file')).toBe(
			true,
		);
	});
});

/** Requests a path that is not an alias, so its lexical and canonical forms are the same. */
function isPathAllowed(context: PathAccessContext, virtualPath: string, kind: PathKind): boolean {
	return isProjectContextPathAllowed(context, virtualPath, virtualPath, kind);
}

function pathAccessContext(overrides: Partial<PathAccessContext> = {}): PathAccessContext {
	return {
		warehouseTableAccess: { enforced: false },
		warehouseColumnSecurity: { enforced: false },
		docsContextAccess: { enforced: false },
		filesContextAccess: { enforced: false },
		mcpAccess: { mode: 'all' },
		...overrides,
	};
}

function docsContext(access: DocsContextAccess): PathAccessContext {
	return pathAccessContext({ docsContextAccess: { enforced: true, access } });
}

function filesContext(access: FilesContextAccess): PathAccessContext {
	return pathAccessContext({ filesContextAccess: { enforced: true, access } });
}
