import { posix } from 'node:path';

import type { JSXAttribute, JSXElement, Program } from '@babel/types';
import { traverseFast } from '@babel/types';

import { parseScript, STORY_KIT_MODULE } from './story-kit-jsx';

const RECHARTS_MODULE = 'recharts';
const SCRIPT_EXTENSION = /\.[jt]sx?$/i;
const NAMESPACE_IMPORT = '*';
const BLOCK_COMPONENT = 'Block';
const KIT_VISUALS = new Set([BLOCK_COMPONENT, 'KpiCard', 'BarChart', 'LineChart', 'Chart', 'DataTable', 'PointMap']);
const RECHARTS_VISUALS = new Set([
	'AreaChart',
	'BarChart',
	'ComposedChart',
	'FunnelChart',
	'LineChart',
	'PieChart',
	'RadarChart',
	'RadialBarChart',
	'Sankey',
	'ScatterChart',
	'Treemap',
]);
const QUERY_SOURCE_PROPS = new Set(['queryId', 'sql']);
const HTML_MODULE = '';
const HTML_TABLE = 'table';

interface ImportedName {
	module: string;
	name: string;
}

interface RenderedElement {
	module: string;
	component: string;
	line: number;
	hasQuerySource: boolean;
	start: number;
	end: number;
}

interface ComponentUse {
	module: string;
	from: string;
	inBlock: boolean;
}

interface ScriptFile {
	path: string;
	elements: RenderedElement[];
	relativeImports: Map<string, string>;
}

/** Charts, tables and KPIs whose block cannot show their SQL, so users cannot view, edit or ask about their query. */
export function findVisualsWithoutQuery(files: { path: string; content: string }[]): string[] {
	const scripts = files.flatMap((file) => readScriptFile(file.path, file.content) ?? []);
	const coveredModules = modulesCoveredByBlocks(scripts);
	return scripts.flatMap((script) => warningsOf(script, coveredModules.has(moduleKey(script.path))));
}

function warningsOf(script: ScriptFile, isCovered: boolean): string[] {
	const blocks = script.elements.filter(isBlockWithQuery);
	return script.elements.flatMap((element) => {
		const location = `${script.path}:${element.line}`;
		if (element.module === STORY_KIT_MODULE && KIT_VISUALS.has(element.component) && !element.hasQuerySource) {
			return [
				`${location}: <${element.component}> has no queryId, so its SQL cannot be viewed. Pass the queryId of the query it shows.`,
			];
		}
		if (isCovered || isInsideAny(element, blocks)) {
			return [];
		}
		if (element.module === RECHARTS_MODULE && RECHARTS_VISUALS.has(element.component)) {
			return [
				`${location}: the Recharts <${element.component}> is not inside a <Block kind="chart" queryId="...">, so its SQL cannot be viewed.`,
			];
		}
		if (element.module === HTML_MODULE && element.component === HTML_TABLE) {
			return [
				`${location}: the <table> is not inside a <Block kind="table" queryId="...">, so its SQL cannot be viewed.`,
			];
		}
		return [];
	});
}

/**
 * A component file is covered when every file rendering it does so inside a Block tied to a query, or is covered
 * itself. Files that only render each other in a loop stay uncovered.
 */
function modulesCoveredByBlocks(scripts: ScriptFile[]): Set<string> {
	const uses = scripts.flatMap(componentUses);
	const modules = new Set(uses.map((use) => use.module));
	const covered = new Set<string>();
	let grew = true;
	while (grew) {
		const newlyCovered = [...modules].filter(
			(module) =>
				!covered.has(module) &&
				uses.filter((use) => use.module === module).every((use) => use.inBlock || covered.has(use.from)),
		);
		newlyCovered.forEach((module) => covered.add(module));
		grew = newlyCovered.length > 0;
	}
	return covered;
}

function componentUses(script: ScriptFile): ComponentUse[] {
	const blocks = script.elements.filter(isBlockWithQuery);
	const from = moduleKey(script.path);
	return script.elements.flatMap((element) => {
		const module = script.relativeImports.get(element.module);
		return module ? [{ module, from, inBlock: isInsideAny(element, blocks) }] : [];
	});
}

function isBlockWithQuery(element: RenderedElement): boolean {
	return element.module === STORY_KIT_MODULE && element.component === BLOCK_COMPONENT && element.hasQuerySource;
}

function isInsideAny(element: RenderedElement, blocks: RenderedElement[]): boolean {
	return blocks.some((block) => block.start < element.start && element.end < block.end);
}

function readScriptFile(path: string, content: string): ScriptFile | null {
	if (!SCRIPT_EXTENSION.test(path)) {
		return null;
	}
	const program = parseScript(path, content);
	if (program?.type !== 'Program') {
		return null;
	}
	const imports = readImports(program);
	const elements: RenderedElement[] = [];
	traverseFast(program, (node) => {
		if (node.type === 'JSXElement') {
			const element = toRenderedElement(node, imports);
			if (element) {
				elements.push(element);
			}
		}
	});
	const relativeImports = new Map(
		[...new Set([...imports.values()].map((imported) => imported.module))]
			.filter((module) => module.startsWith('.'))
			.map((module) => [module, moduleKey(posix.join(posix.dirname(path), module))]),
	);
	return { path, elements, relativeImports };
}

function readImports(program: Program): Map<string, ImportedName> {
	const imports = new Map<string, ImportedName>();
	for (const statement of program.body) {
		if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') {
			continue;
		}
		const module = statement.source.value;
		for (const specifier of statement.specifiers) {
			if (specifier.type === 'ImportNamespaceSpecifier') {
				imports.set(specifier.local.name, { module, name: NAMESPACE_IMPORT });
			} else if (specifier.type === 'ImportDefaultSpecifier') {
				imports.set(specifier.local.name, { module, name: 'default' });
			} else if (specifier.importKind !== 'type') {
				const imported = specifier.imported;
				imports.set(specifier.local.name, {
					module,
					name: imported.type === 'Identifier' ? imported.name : imported.value,
				});
			}
		}
	}
	return imports;
}

function toRenderedElement(node: JSXElement, imports: Map<string, ImportedName>): RenderedElement | null {
	const imported = resolveImportedName(node.openingElement.name, imports);
	if (!imported || node.start == null || node.end == null) {
		return null;
	}
	return {
		module: imported.module,
		component: imported.name,
		line: node.loc?.start.line ?? 1,
		hasQuerySource: hasQuerySource(node.openingElement.attributes),
		start: node.start,
		end: node.end,
	};
}

function resolveImportedName(
	name: JSXElement['openingElement']['name'],
	imports: Map<string, ImportedName>,
): ImportedName | null {
	if (name.type === 'JSXIdentifier') {
		return name.name === HTML_TABLE ? { module: HTML_MODULE, name: HTML_TABLE } : (imports.get(name.name) ?? null);
	}
	if (name.type !== 'JSXMemberExpression' || name.object.type !== 'JSXIdentifier') {
		return null;
	}
	const namespace = imports.get(name.object.name);
	return namespace?.name === NAMESPACE_IMPORT ? { module: namespace.module, name: name.property.name } : null;
}

/** Spread props or a computed value may well hold a query, so only a missing, empty or null one counts as none. */
function hasQuerySource(attributes: JSXElement['openingElement']['attributes']): boolean {
	return attributes.some((attribute) => attribute.type === 'JSXSpreadAttribute' || isQuerySource(attribute));
}

function isQuerySource(attribute: JSXAttribute): boolean {
	if (attribute.name.type !== 'JSXIdentifier' || !QUERY_SOURCE_PROPS.has(attribute.name.name)) {
		return false;
	}
	const value = attribute.value;
	if (value?.type === 'StringLiteral') {
		return value.value.trim() !== '';
	}
	if (value?.type !== 'JSXExpressionContainer') {
		return false;
	}
	const expression = value.expression;
	if (expression.type === 'StringLiteral') {
		return expression.value.trim() !== '';
	}
	return (
		expression.type !== 'JSXEmptyExpression' &&
		expression.type !== 'NullLiteral' &&
		!(expression.type === 'Identifier' && expression.name === 'undefined')
	);
}

/** Imports leave out the extension and an `/index` file name, so paths are compared without them. */
function moduleKey(path: string): string {
	return posix
		.normalize(path)
		.replace(SCRIPT_EXTENSION, '')
		.replace(/\/index$/, '');
}
