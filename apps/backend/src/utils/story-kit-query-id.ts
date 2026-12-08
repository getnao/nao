import type { ImportDeclaration, JSXAttribute, JSXElement, Program } from '@babel/types';
import { traverseFast } from '@babel/types';

import { parseScript } from './story-kit-jsx';

const KIT_MODULE = '@nao/story-kit';
const RECHARTS_MODULE = 'recharts';
const SCRIPT_FILE = /\.(jsx?|tsx?)$/i;

const KIT_VISUALS = new Set(['Block', 'KpiCard', 'BarChart', 'LineChart', 'Chart', 'DataTable', 'PointMap']);
const RECHARTS_VISUALS = new Set([
	'AreaChart',
	'BarChart',
	'ComposedChart',
	'Funnel',
	'LineChart',
	'PieChart',
	'RadarChart',
	'RadialBarChart',
	'ScatterChart',
	'Treemap',
]);

interface VisualImportNames {
	kit: Map<string, string>;
	kitNamespace: string | null;
	recharts: Map<string, string>;
	rechartsNamespace: string | null;
}

interface LocatedVisual {
	source: 'kit' | 'recharts';
	component: string;
	queryId: boolean;
	start: number;
	end: number;
}

/** Warnings for charts, tables and KPIs that would hide View SQL, Edit and Ask. */
export function visualQueryIdWarnings(files: { path: string; content: string }[]): string[] {
	return files.flatMap((file) => warningsInFile(file.path, file.content));
}

function warningsInFile(path: string, source: string): string[] {
	if (!SCRIPT_FILE.test(path)) {
		return [];
	}
	const program = parseScript(path, source);
	if (program?.type !== 'Program') {
		return [];
	}
	const visuals = collectVisuals(program, readVisualImports(program));
	const blocks = visuals.filter((visual) => visual.source === 'kit' && visual.component === 'Block');
	return visuals.flatMap((visual) => warningFor(path, visual, blocks));
}

function warningFor(path: string, visual: LocatedVisual, blocks: LocatedVisual[]): string[] {
	if (visual.source === 'kit' && !visual.queryId) {
		return [
			`${path}: <${visual.component}> has no queryId. Pass queryId on the kit block (one query per visual), or wrap it in <Block kind="chart|table|kpi" queryId={…} title description>, so users can view its SQL.`,
		];
	}
	if (visual.source === 'recharts' && !enclosingBlock(visual, blocks)) {
		return [
			`${path}: a recharts <${visual.component}> is not wrapped in <Block kind="chart" queryId={…}>. Wrap it so users can view its SQL, edit and ask.`,
		];
	}
	return [];
}

function enclosingBlock(visual: LocatedVisual, blocks: LocatedVisual[]): LocatedVisual | undefined {
	return blocks.find((block) => block.start < visual.start && block.end > visual.end);
}

function collectVisuals(program: Program, names: VisualImportNames): LocatedVisual[] {
	const visuals: LocatedVisual[] = [];
	traverseFast(program, (node) => {
		if (node.type !== 'JSXElement' || node.start == null || node.end == null) {
			return;
		}
		const resolved = resolveVisual(node.openingElement.name, names);
		if (!resolved) {
			return;
		}
		visuals.push({
			...resolved,
			queryId: hasQueryId(node.openingElement.attributes),
			start: node.start,
			end: node.end,
		});
	});
	return visuals;
}

function resolveVisual(
	name: JSXElement['openingElement']['name'],
	names: VisualImportNames,
): { source: 'kit' | 'recharts'; component: string } | null {
	if (name.type === 'JSXIdentifier') {
		return resolveLocalVisual(name.name, names);
	}
	if (name.type !== 'JSXMemberExpression' || name.object.type !== 'JSXIdentifier') {
		return null;
	}
	return resolveNamespacedVisual(name.object.name, name.property.name, names);
}

function resolveLocalVisual(
	localName: string,
	names: VisualImportNames,
): { source: 'kit' | 'recharts'; component: string } | null {
	const kit = names.kit.get(localName);
	if (kit && KIT_VISUALS.has(kit)) {
		return { source: 'kit', component: kit };
	}
	const recharts = names.recharts.get(localName);
	if (recharts && RECHARTS_VISUALS.has(recharts)) {
		return { source: 'recharts', component: recharts };
	}
	return null;
}

function resolveNamespacedVisual(
	objectName: string,
	propertyName: string,
	names: VisualImportNames,
): { source: 'kit' | 'recharts'; component: string } | null {
	if (objectName === names.kitNamespace && KIT_VISUALS.has(propertyName)) {
		return { source: 'kit', component: propertyName };
	}
	if (objectName === names.rechartsNamespace && RECHARTS_VISUALS.has(propertyName)) {
		return { source: 'recharts', component: propertyName };
	}
	return null;
}

function hasQueryId(attributes: JSXElement['openingElement']['attributes']): boolean {
	return attributes.some((attribute) => attribute.type === 'JSXAttribute' && isPresentQueryId(attribute));
}

function isPresentQueryId(attribute: JSXAttribute): boolean {
	if (attribute.name.type !== 'JSXIdentifier' || attribute.name.name !== 'queryId') {
		return false;
	}
	const value = attribute.value;
	if (value === null || value === undefined) {
		return false;
	}
	if (value.type === 'StringLiteral') {
		return value.value.trim().length > 0;
	}
	if (value.type !== 'JSXExpressionContainer') {
		return false;
	}
	const expression = value.expression;
	if (expression.type === 'JSXEmptyExpression' || expression.type === 'NullLiteral') {
		return false;
	}
	if (expression.type === 'Identifier' && expression.name === 'undefined') {
		return false;
	}
	if (expression.type === 'StringLiteral') {
		return expression.value.trim().length > 0;
	}
	return true;
}

function readVisualImports(program: Program): VisualImportNames {
	const names: VisualImportNames = {
		kit: new Map(),
		kitNamespace: null,
		recharts: new Map(),
		rechartsNamespace: null,
	};
	for (const statement of program.body) {
		if (statement.type !== 'ImportDeclaration') {
			continue;
		}
		if (statement.source.value === KIT_MODULE) {
			collectImport(statement, names.kit, (namespace) => {
				names.kitNamespace = namespace;
			});
		}
		if (statement.source.value === RECHARTS_MODULE) {
			collectImport(statement, names.recharts, (namespace) => {
				names.rechartsNamespace = namespace;
			});
		}
	}
	return names;
}

function collectImport(
	declaration: ImportDeclaration,
	locals: Map<string, string>,
	setNamespace: (name: string) => void,
): void {
	if (declaration.importKind === 'type' || declaration.importKind === 'typeof') {
		return;
	}
	for (const specifier of declaration.specifiers) {
		if (specifier.type === 'ImportNamespaceSpecifier') {
			setNamespace(specifier.local.name);
			continue;
		}
		if (specifier.type !== 'ImportSpecifier' || isTypeOnly(specifier.importKind)) {
			continue;
		}
		const imported = specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
		locals.set(specifier.local.name, imported);
	}
}

function isTypeOnly(importKind: ImportDeclaration['importKind'] | undefined): boolean {
	return importKind === 'type' || importKind === 'typeof';
}
