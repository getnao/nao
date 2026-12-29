import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { parse } from '@babel/parser';
import type { Expression, ImportDeclaration, JSXAttribute, JSXElement, Node, Program, Statement } from '@babel/types';
import { traverseFast } from '@babel/types';
import { barChartType, lineChartType } from '@nao/shared/chart-types';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type { StoryKitBlockChange, StoryKitBlockRef, StoryKitEditableBlock } from '@nao/shared/story-app';
import { isStoryKitEditableBlock } from '@nao/shared/story-app';
import type { pageRender } from '@nao/shared/tools';

export interface KitElement {
	component: StoryKitEditableBlock;
	attributes: KitAttribute[];
	hasSpread: boolean;
	nameRanges: SourceRange[];
	attributesEnd: number;
}

interface KitAttribute extends SourceRange {
	name: string;
	value: unknown;
}

interface SourceRange {
	start: number;
	end: number;
}

interface KitImport {
	localNames: Map<string, string>;
	namespace: string | null;
	lastSpecifierEnd: number | null;
	takenNames: Set<string>;
}

interface RenderedRoot {
	isDeck: boolean;
	childrenEnd: number;
}

export interface KitSource {
	elements: KitElement[];
	kitImport: KitImport;
}

interface SourceEdit extends SourceRange {
	text: string;
}

interface KitVisual extends SourceRange {
	chart: pageRender.PageChart;
}

interface StorySourceFile {
	path: string;
	content: string;
}

/** An image can be added at the end of a story, but is not edited in place like the other blocks. */
export type StoryKitAppendedBlock = StoryKitBlockRef | { component: 'Image'; props: Record<string, unknown> };

export class StoryKitJsxEditError extends Error {}

export const STORY_KIT_MODULE = '@nao/story-kit';
export const SCRIPT_EXTENSION = /\.[jt]sx?$/i;
const IMPORTED_SCRIPT_EXTENSIONS = ['jsx', 'tsx', 'js', 'ts'];
const DYNAMIC = Symbol('dynamic');
const IGNORED_ATTRIBUTES = new Set(['key', 'ref']);
const JS_IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const PLAIN_JSX_STRING = /^[^"\\{}<>&\r\n]*$/;
const DECK_COMPONENT = 'Slides';
const SLIDE_COMPONENT = 'Slide';
const BLOCK_COMPONENT = 'Block';
const CHART_VISUAL_KIND = 'chart';
const KPI_VISUAL_KIND = 'kpi_card';
const TABLE_VISUAL_KIND = 'table';
const MAP_VISUAL_KIND = 'map';
const BLOCK_VISUAL_KINDS = new Map([
	['kpi', KPI_VISUAL_KIND],
	['table', TABLE_VISUAL_KIND],
	['data-table', TABLE_VISUAL_KIND],
	['map', MAP_VISUAL_KIND],
	['point-map', MAP_VISUAL_KIND],
]);

/** Every kit block rendered by a script file, with where its tag name and props sit in the source. */
export function parseKitSource(path: string, source: string): KitSource | null {
	const program = parseScript(path, source);
	if (!program) {
		return null;
	}
	const kitImport = readKitImport(program);
	if (kitImport.localNames.size === 0 && kitImport.namespace === null) {
		return { elements: [], kitImport };
	}
	const elements: KitElement[] = [];
	traverseFast(program, (node) => {
		if (node.type === 'JSXElement') {
			const element = toKitElement(node, kitImport);
			if (element) {
				elements.push(element);
			}
		}
	});
	return { elements, kitImport };
}

/**
 * The charts, KPIs, tables and maps a script file renders with the kit, in source order, with their title when it is
 * written as a literal. A block rendered in a loop or under a condition is listed once, and a block inside another
 * one is part of it.
 */
export function listKitVisuals(path: string, source: string): pageRender.PageChart[] {
	const program = parseScript(path, source);
	if (!program) {
		return [];
	}
	const kitImport = readKitImport(program);
	const visuals: KitVisual[] = [];
	traverseFast(program, (node) => {
		const visual = node.type === 'JSXElement' ? toKitVisual(node, kitImport) : null;
		if (visual) {
			visuals.push(visual);
		}
	});
	return visuals
		.filter((visual) => !visuals.some((outer) => outer.start < visual.start && visual.end < outer.end))
		.map((visual) => visual.chart);
}

/**
 * A rendered block matches a source element when every literal prop in the source equals what the block
 * received. Props computed in code cannot be compared, so they never rule an element out.
 */
export function matchesKitBlock(element: KitElement, block: StoryKitBlockRef): boolean {
	if (element.component !== block.component) {
		return false;
	}
	const attributeNames = new Set(element.attributes.map((attribute) => attribute.name));
	const literalsMatch = element.attributes.every(
		(attribute) =>
			attribute.value === DYNAMIC ||
			(attribute.name in block.props && isDeepStrictEqual(toJson(attribute.value), block.props[attribute.name])),
	);
	const everyPropWritten = element.hasSpread || Object.keys(block.props).every((name) => attributeNames.has(name));
	return literalsMatch && everyPropWritten;
}

export function applyKitBlockChange(
	source: string,
	kitSource: KitSource,
	element: KitElement,
	change: StoryKitBlockChange,
): string {
	const edits: SourceEdit[] = [];
	const insertions: string[] = [];

	for (const name of change.unset.filter((unsetName) => !Object.hasOwn(change.set, unsetName))) {
		const attribute = findEditableAttribute(element, name);
		if (attribute) {
			edits.push({ start: startOfLeadingWhitespace(source, attribute.start), end: attribute.end, text: '' });
		}
	}
	for (const [name, value] of Object.entries(change.set)) {
		if (!JS_IDENTIFIER.test(name)) {
			throw new StoryKitJsxEditError(`"${name}" is not a valid prop name.`);
		}
		const attribute = findEditableAttribute(element, name);
		const text = `${name}=${toJsxAttributeValue(value)}`;
		if (attribute) {
			edits.push({ start: attribute.start, end: attribute.end, text });
		} else {
			insertions.push(` ${text}`);
		}
	}
	if (insertions.length > 0) {
		edits.push({ start: element.attributesEnd, end: element.attributesEnd, text: insertions.join('') });
	}
	if (change.component && change.component !== element.component) {
		edits.push(...renameElement(kitSource.kitImport, element, change.component));
	}

	return applyEdits(source, edits);
}

/** Gives every DataTable without formats of its own the conditional formats the chat shows for its query. */
export function injectDataTableFormats(
	path: string,
	source: string,
	formatsByQueryId: Record<string, ColumnConditionalFormats>,
): string {
	const kitSource = parseKitSource(path, source);
	const target = kitSource?.elements.find((element) => inheritedFormats(element, formatsByQueryId));
	if (!kitSource || !target) {
		return source;
	}
	const change = { set: { conditionalFormats: inheritedFormats(target, formatsByQueryId) }, unset: [] };
	return injectDataTableFormats(path, applyKitBlockChange(source, kitSource, target, change), formatsByQueryId);
}

/** The file holding the story's layout: an entry that only renders a component of the story, like `<Report />`, leaves it to that component's file. */
export function findLayoutFile<File extends StorySourceFile>(files: File[], entry: File): File {
	const visited = new Set<string>();
	let layout = entry;
	while (!visited.has(layout.path)) {
		visited.add(layout.path);
		layout = findRenderedComponentFile(files, layout) ?? layout;
	}
	return layout;
}

/**
 * Adds a kit block after the last child of the element the file's default export renders, like a block
 * appended at the end of a markdown story. In a deck, the block gets a slide of its own.
 */
export function appendKitBlock(path: string, source: string, block: StoryKitAppendedBlock): string {
	const program = parseScript(path, source);
	if (program?.type !== 'Program') {
		throw new StoryKitJsxEditError(`${path} could not be read.`);
	}
	const kitImport = readKitImport(program);
	const root = findRenderedRoot(program, kitImport);
	if (!root) {
		throw new StoryKitJsxEditError(
			`Could not find the layout ${path} renders, so the block was not added. Ask the agent to add it.`,
		);
	}

	const edits: SourceEdit[] = [];
	const blockName = referenceKitComponent(kitImport, block.component, edits);
	let element = `<${blockName}${toJsxAttributes(block.props)} />`;
	if (root.isDeck) {
		const slideName = referenceKitComponent(kitImport, SLIDE_COMPONENT, edits);
		element = `<${slideName}${toJsxAttributes({ title: block.props.title })}>\n${element}\n</${slideName}>`;
	}
	edits.push({ start: root.childrenEnd, end: root.childrenEnd, text: `\n${element}\n` });
	return applyEdits(source, edits);
}

export function parseScript(path: string, source: string): Node | null {
	const isTypeScript = /\.tsx?$/i.test(path);
	const hasJsx = !/\.ts$/i.test(path);
	try {
		return parse(source, {
			sourceType: 'module',
			plugins: [...(isTypeScript ? (['typescript'] as const) : []), ...(hasJsx ? (['jsx'] as const) : [])],
		}).program;
	} catch {
		return null;
	}
}

function readKitImport(program: Node): KitImport {
	const kitImport: KitImport = {
		localNames: new Map(),
		namespace: null,
		lastSpecifierEnd: null,
		takenNames: collectIdentifierNames(program),
	};
	if (program.type !== 'Program') {
		return kitImport;
	}
	const declarations = program.body.filter(isKitValueImport);
	for (const declaration of declarations) {
		for (const specifier of declaration.specifiers) {
			if (specifier.type === 'ImportNamespaceSpecifier') {
				kitImport.namespace = specifier.local.name;
				continue;
			}
			if (specifier.type !== 'ImportSpecifier' || isTypeOnly(specifier.importKind)) {
				continue;
			}
			kitImport.lastSpecifierEnd = specifier.end ?? kitImport.lastSpecifierEnd;
			const imported =
				specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
			kitImport.localNames.set(imported, specifier.local.name);
		}
	}
	return kitImport;
}

/** Type-only imports vanish from the build, so a component referenced through one would be undefined at runtime. */
function isKitValueImport(statement: Statement): statement is ImportDeclaration {
	return (
		statement.type === 'ImportDeclaration' &&
		statement.source.value === STORY_KIT_MODULE &&
		!isTypeOnly(statement.importKind)
	);
}

function isTypeOnly(importKind: ImportDeclaration['importKind']): boolean {
	return importKind === 'type' || importKind === 'typeof';
}

function toKitElement(node: JSXElement, kitImport: KitImport): KitElement | null {
	const opening = node.openingElement;
	const component = resolveComponent(opening.name, kitImport);
	if (!component) {
		return null;
	}
	const attributes: KitAttribute[] = [];
	let hasSpread = false;
	for (const attribute of opening.attributes) {
		if (attribute.type === 'JSXSpreadAttribute') {
			hasSpread = true;
			continue;
		}
		const name = attribute.name.type === 'JSXIdentifier' ? attribute.name.name : null;
		if (name && !IGNORED_ATTRIBUTES.has(name)) {
			attributes.push({ name, start: attribute.start!, end: attribute.end!, value: attributeValue(attribute) });
		}
	}
	const nameRanges = [opening.name, node.closingElement?.name]
		.filter((name) => name !== undefined)
		.map((name) => ({ start: name.start!, end: name.end! }));
	const lastAttribute = opening.attributes.at(-1);
	return {
		component,
		attributes,
		hasSpread,
		nameRanges,
		attributesEnd: lastAttribute?.end ?? opening.name.end!,
	};
}

function resolveComponent(name: JSXElement['openingElement']['name'], kitImport: KitImport) {
	const component = resolveKitName(name, kitImport);
	return component && isStoryKitEditableBlock(component) ? component : null;
}

function resolveKitName(name: JSXElement['openingElement']['name'], kitImport: KitImport): string | null {
	if (name.type === 'JSXIdentifier') {
		for (const [component, localName] of kitImport.localNames) {
			if (localName === name.name) {
				return component;
			}
		}
		return null;
	}
	if (
		name.type === 'JSXMemberExpression' &&
		name.object.type === 'JSXIdentifier' &&
		name.object.name === kitImport.namespace
	) {
		return name.property.name;
	}
	return null;
}

function toKitVisual(node: JSXElement, kitImport: KitImport): KitVisual | null {
	const component = resolveKitName(node.openingElement.name, kitImport);
	const props = component ? literalProps(node.openingElement.attributes) : {};
	const kind = component ? kitVisualKind(component, props) : null;
	if (!kind) {
		return null;
	}
	const chart = typeof props.title === 'string' ? { title: props.title, kind } : { kind };
	return { chart, start: node.start!, end: node.end! };
}

function kitVisualKind(component: string, props: Record<string, unknown>): string | null {
	switch (component) {
		case 'BarChart':
			return barChartType(props.stacked === true, props.horizontal === true, props.percent === true);
		case 'LineChart':
			return lineChartType(props.area === true, props.stacked === true, props.percent === true);
		case 'Chart':
			return typeof props.type === 'string' ? props.type : CHART_VISUAL_KIND;
		case 'KpiCard':
			return KPI_VISUAL_KIND;
		case 'DataTable':
			return TABLE_VISUAL_KIND;
		case 'PointMap':
			return MAP_VISUAL_KIND;
		case BLOCK_COMPONENT:
			return blockVisualKind(props.kind);
		default:
			return null;
	}
}

/** A Block wraps a visual the kit lacks; its kind is free text such as "chart", "table", "funnel" or "heatmap". */
function blockVisualKind(kind: unknown): string {
	return (typeof kind === 'string' && BLOCK_VISUAL_KINDS.get(kind)) || CHART_VISUAL_KIND;
}

function literalProps(attributes: JSXElement['openingElement']['attributes']): Record<string, unknown> {
	return Object.fromEntries(
		attributes.flatMap((attribute) => {
			if (attribute.type !== 'JSXAttribute' || attribute.name.type !== 'JSXIdentifier') {
				return [];
			}
			const value = attributeValue(attribute);
			return value === DYNAMIC ? [] : [[attribute.name.name, value]];
		}),
	);
}

function attributeValue(attribute: JSXAttribute): unknown {
	const { value } = attribute;
	if (value === null || value === undefined) {
		return true;
	}
	if (value.type === 'StringLiteral') {
		return value.value;
	}
	if (value.type === 'JSXExpressionContainer' && value.expression.type !== 'JSXEmptyExpression') {
		return literalValue(value.expression);
	}
	return DYNAMIC;
}

function literalValue(node: Expression): unknown {
	switch (node.type) {
		case 'StringLiteral':
		case 'NumericLiteral':
		case 'BooleanLiteral':
			return node.value;
		case 'NullLiteral':
			return null;
		case 'TemplateLiteral':
			return node.expressions.length === 0 ? node.quasis[0].value.cooked : DYNAMIC;
		case 'UnaryExpression':
			return node.operator === '-' && node.argument.type === 'NumericLiteral' ? -node.argument.value : DYNAMIC;
		case 'ArrayExpression':
			return literalArray(node.elements);
		case 'ObjectExpression':
			return literalObject(node.properties);
		default:
			return DYNAMIC;
	}
}

function literalArray(elements: (Node | null)[]): unknown {
	const values = elements.map((element) =>
		element && element.type !== 'SpreadElement' ? literalValue(element as Expression) : DYNAMIC,
	);
	return values.includes(DYNAMIC) ? DYNAMIC : values;
}

function literalObject(properties: Node[]): unknown {
	const entries: [string, unknown][] = [];
	for (const property of properties) {
		if (property.type !== 'ObjectProperty' || property.computed) {
			return DYNAMIC;
		}
		const key = property.key;
		const name = key.type === 'Identifier' ? key.name : key.type === 'StringLiteral' ? key.value : undefined;
		const value = literalValue(property.value as Expression);
		if (name === undefined || value === DYNAMIC) {
			return DYNAMIC;
		}
		entries.push([name, value]);
	}
	return Object.fromEntries(entries);
}

function inheritedFormats(
	element: KitElement,
	formatsByQueryId: Record<string, ColumnConditionalFormats>,
): ColumnConditionalFormats | undefined {
	if (element.component !== 'DataTable' || element.hasSpread) {
		return undefined;
	}
	const attribute = (name: string) => element.attributes.find((candidate) => candidate.name === name);
	const queryId = attribute('queryId')?.value;
	return typeof queryId === 'string' && !attribute('conditionalFormats') ? formatsByQueryId[queryId] : undefined;
}

function findEditableAttribute(element: KitElement, name: string): KitAttribute | undefined {
	const attribute = element.attributes.find((candidate) => candidate.name === name);
	if (attribute?.value === DYNAMIC) {
		throw new StoryKitJsxEditError(`"${name}" is computed in the story's code. Ask the agent to change it.`);
	}
	return attribute;
}

function renameElement(kitImport: KitImport, element: KitElement, component: StoryKitEditableBlock): SourceEdit[] {
	const edits: SourceEdit[] = [];
	const localName = referenceKitComponent(kitImport, component, edits);
	for (const range of element.nameRanges) {
		edits.push({ ...range, text: localName });
	}
	return edits;
}

/** The name the file can render a kit component by, importing it first when it is not imported yet. */
function referenceKitComponent(kitImport: KitImport, component: string, edits: SourceEdit[]): string {
	const localName = kitImport.localNames.get(component);
	if (localName) {
		return localName;
	}
	if (kitImport.namespace) {
		return `${kitImport.namespace}.${component}`;
	}
	const name = unusedName(component, kitImport.takenNames);
	const specifier = name === component ? component : `${component} as ${name}`;
	if (kitImport.lastSpecifierEnd === null) {
		edits.push({ start: 0, end: 0, text: `import { ${specifier} } from "${STORY_KIT_MODULE}";\n` });
	} else {
		edits.push({ start: kitImport.lastSpecifierEnd, end: kitImport.lastSpecifierEnd, text: `, ${specifier}` });
	}
	kitImport.localNames.set(component, name);
	kitImport.takenNames.add(name);
	return name;
}

/** The file may already declare a name of its own like `Chart`, so the kit's is then imported under an alias. */
function unusedName(component: string, takenNames: Set<string>): string {
	if (!takenNames.has(component)) {
		return component;
	}
	let candidate = `Kit${component}`;
	for (let suffix = 2; takenNames.has(candidate); suffix++) {
		candidate = `Kit${component}${suffix}`;
	}
	return candidate;
}

function collectIdentifierNames(program: Node): Set<string> {
	const names = new Set<string>();
	traverseFast(program, (node) => {
		if (node.type === 'Identifier' || node.type === 'JSXIdentifier') {
			names.add(node.name);
		}
	});
	return names;
}

/** Imports leave out the extension and an `/index` file name, so paths are compared without them. */
export function moduleKey(path: string): string {
	return posix
		.normalize(path)
		.replace(SCRIPT_EXTENSION, '')
		.replace(/\/index$/, '');
}

function findRenderedComponentFile<File extends StorySourceFile>(files: File[], file: File): File | null {
	const program = parseScript(file.path, file.content);
	if (program?.type !== 'Program') {
		return null;
	}
	const rendered = renderedByDefaultExport(program);
	if (rendered?.type !== 'JSXElement' || rendered.closingElement) {
		return null;
	}
	const name = rendered.openingElement.name;
	const module = name.type === 'JSXIdentifier' ? defaultImportSource(program, name.name) : null;
	if (!module?.startsWith('.')) {
		return null;
	}
	return resolveImportedFile(files, file.path, module);
}

/** Tries the paths in the order the story builder does, so the file edited is the one the story renders. */
function resolveImportedFile<File extends StorySourceFile>(
	files: File[],
	importer: string,
	module: string,
): File | null {
	const base = posix.join(posix.dirname(importer), module);
	const candidates = [
		base,
		...IMPORTED_SCRIPT_EXTENSIONS.map((extension) => `${base}.${extension}`),
		...IMPORTED_SCRIPT_EXTENSIONS.map((extension) => `${base}/index.${extension}`),
	];
	const filesByPath = new Map(files.map((candidate) => [candidate.path, candidate]));
	return (
		candidates.map((candidate) => filesByPath.get(candidate)).find((candidate) => candidate !== undefined) ?? null
	);
}

function defaultImportSource(program: Program, localName: string): string | null {
	const declaration = program.body.find(
		(statement): statement is ImportDeclaration =>
			statement.type === 'ImportDeclaration' &&
			!isTypeOnly(statement.importKind) &&
			statement.specifiers.some(
				(specifier) => specifier.type === 'ImportDefaultSpecifier' && specifier.local.name === localName,
			),
	);
	return declaration?.source.value ?? null;
}

function findRenderedRoot(program: Program, kitImport: KitImport): RenderedRoot | null {
	const rendered = renderedByDefaultExport(program);
	if (rendered?.type === 'JSXFragment') {
		const deck = findFragmentDeck(rendered.children, kitImport);
		return deck ? deckRoot(deck) : { isDeck: false, childrenEnd: rendered.closingFragment.start! };
	}
	if (rendered?.type !== 'JSXElement' || !rendered.closingElement) {
		return null;
	}
	return isKitDeck(rendered, kitImport)
		? deckRoot(rendered)
		: { isDeck: false, childrenEnd: rendered.closingElement.start! };
}

/** A fragment wrapping a deck (with a header beside it, say) still adds its blocks as slides of that deck. */
function findFragmentDeck(children: Node[], kitImport: KitImport): JSXElement | null {
	const deck = children.find(
		(child): child is JSXElement => child.type === 'JSXElement' && isKitDeck(child, kitImport),
	);
	return deck?.closingElement ? deck : null;
}

function deckRoot(deck: JSXElement): RenderedRoot {
	return { isDeck: true, childrenEnd: deck.closingElement!.start! };
}

function renderedByDefaultExport(program: Program): Node | null {
	const component = findDefaultExportedFunction(program);
	return component ? renderedExpression(component) : null;
}

function findDefaultExportedFunction(program: Program): Node | null {
	const exported = program.body.find((statement) => statement.type === 'ExportDefaultDeclaration')?.declaration;
	if (exported?.type !== 'Identifier') {
		return exported ?? null;
	}
	return program.body.map((statement) => declaredFunction(statement, exported.name)).find(Boolean) ?? null;
}

function declaredFunction(statement: Statement, name: string): Node | null {
	if (statement.type === 'FunctionDeclaration') {
		return statement.id?.name === name ? statement : null;
	}
	if (statement.type !== 'VariableDeclaration') {
		return null;
	}
	const declarator = statement.declarations.find(
		(candidate) => candidate.id.type === 'Identifier' && candidate.id.name === name,
	);
	return declarator?.init ?? null;
}

/** What a component returns last at the top of its body, the layout its other blocks sit in. */
function renderedExpression(component: Node): Node | null {
	if (
		component.type !== 'FunctionDeclaration' &&
		component.type !== 'FunctionExpression' &&
		component.type !== 'ArrowFunctionExpression'
	) {
		return null;
	}
	if (component.body.type !== 'BlockStatement') {
		return component.body;
	}
	const lastReturn = component.body.body.filter((statement) => statement.type === 'ReturnStatement').at(-1);
	return lastReturn?.type === 'ReturnStatement' ? (lastReturn.argument ?? null) : null;
}

function isKitDeck(element: JSXElement, kitImport: KitImport): boolean {
	const name = element.openingElement.name;
	if (name.type === 'JSXIdentifier') {
		return kitImport.localNames.get(DECK_COMPONENT) === name.name;
	}
	return (
		name.type === 'JSXMemberExpression' &&
		name.object.type === 'JSXIdentifier' &&
		name.object.name === kitImport.namespace &&
		name.property.name === DECK_COMPONENT
	);
}

function toJsxAttributes(props: Record<string, unknown>): string {
	return Object.entries(props)
		.filter(([, value]) => value !== undefined)
		.map(([name, value]) => {
			if (!JS_IDENTIFIER.test(name)) {
				throw new StoryKitJsxEditError(`"${name}" is not a valid prop name.`);
			}
			return ` ${name}=${toJsxAttributeValue(value)}`;
		})
		.join('');
}

function applyEdits(source: string, edits: SourceEdit[]): string {
	return [...edits]
		.sort((left, right) => right.start - left.start)
		.reduce((text, edit) => `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`, source);
}

function startOfLeadingWhitespace(source: string, index: number): number {
	let start = index;
	while (start > 0 && /\s/.test(source[start - 1])) {
		start--;
	}
	return start;
}

function toJsxAttributeValue(value: unknown): string {
	if (typeof value === 'string' && PLAIN_JSX_STRING.test(value)) {
		return `"${value}"`;
	}
	return `{${toJsLiteral(value)}}`;
}

function toJsLiteral(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(toJsLiteral).join(', ')}]`;
	}
	if (value !== null && typeof value === 'object') {
		const entries = Object.entries(value).map(
			([key, entry]) => `${JS_IDENTIFIER.test(key) ? key : JSON.stringify(key)}: ${toJsLiteral(entry)}`,
		);
		return entries.length > 0 ? `{ ${entries.join(', ')} }` : '{}';
	}
	return JSON.stringify(value) ?? 'undefined';
}

function toJson(value: unknown): unknown {
	return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}
