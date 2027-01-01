import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Editor, useMonaco } from '@monaco-editor/react';
import { Loader2, Sparkles } from 'lucide-react';
import type { Monaco } from '@monaco-editor/react';
import type { editor, IRange, languages, Position } from 'monaco-editor';
import type { SqlCatalogTable, SqlSuggestionKind } from '@/lib/sql-autocomplete';

import { useEditorTheme } from '@/hooks/use-editor-theme';
import { completeSql, findStatementAt } from '@/lib/sql-autocomplete';
import { SQL_SHIKI_THEME, setupSqlHighlighting } from '@/lib/sql-shiki-theme';
import { cn } from '@/lib/utils';

export const SQL_ASSIST_ACTION_ID = 'nao.sql-assist';

const PROMPT_HEIGHT = 44;
const PROMPT_MAX_WIDTH = 640;

/** What turns the editor into an assisted one: the tables to complete from and the model that writes SQL. */
export interface SqlAssist {
	tables: SqlCatalogTable[];
	write: (request: { prompt: string; sql: string }) => Promise<string>;
}

interface SqlCodeEditorProps {
	value: string;
	onChange?: (value: string) => void;
	onMount?: (instance: editor.IStandaloneCodeEditor) => void;
	/** Called on ⌘↵ with the editor focused. */
	onRun?: () => void;
	readOnly?: boolean;
	assist?: SqlAssist;
	options?: editor.IStandaloneEditorConstructionOptions;
}

/**
 * The SQL editor shared by the chat side panel and the SQL editor page. With `assist`, it completes
 * tables and columns as you type and ⌘L asks the model to write or rewrite the statement under the cursor.
 */
export function SqlCodeEditor({ value, onChange, onMount, onRun, readOnly, assist, options }: SqlCodeEditorProps) {
	const themeName = useSqlEditorTheme();
	const [instance, setInstance] = useState<editor.IStandaloneCodeEditor | null>(null);
	const [prompt, setPrompt] = useState<AssistPrompt | null>(null);
	const promptRef = useRef<AssistPrompt | null>(null);
	const live = useRef({ assist, onRun, readOnly });
	live.current = { assist, onRun, readOnly };

	const handleMount = useCallback(
		(mounted: editor.IStandaloneCodeEditor, monaco: Monaco) => {
			registerSqlCompletion(monaco);
			const model = mounted.getModel();
			if (model) {
				tablesByModel.set(model, () => live.current.assist?.tables);
			}
			const canAssist = () => Boolean(live.current.assist) && !live.current.readOnly;
			const openPrompt = () => {
				if (!canAssist()) {
					return;
				}
				promptRef.current ??= openAssistPrompt(mounted, monaco);
				setPrompt(promptRef.current);
			};
			mounted.addAction({ id: SQL_ASSIST_ACTION_ID, label: 'Write SQL with AI', run: openPrompt });
			mounted.onKeyDown((event) => {
				const isShortcut = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
				const handlers = {
					[monaco.KeyCode.KeyL]: canAssist() ? openPrompt : undefined,
					[monaco.KeyCode.Enter]: live.current.onRun,
				};
				const handler = handlers[event.keyCode];
				if (isShortcut && handler) {
					event.preventDefault();
					event.stopPropagation();
					handler();
				}
			});
			setInstance(mounted);
			onMount?.(mounted);
		},
		[onMount],
	);

	const closePrompt = useCallback(() => {
		promptRef.current?.dispose();
		promptRef.current = null;
		setPrompt(null);
		instance?.focus();
	}, [instance]);

	return (
		<>
			<Editor
				value={value}
				onChange={onChange ? (next) => onChange(next ?? '') : undefined}
				onMount={handleMount}
				language='sql'
				theme={themeName}
				options={{
					readOnly,
					minimap: { enabled: false },
					folding: false,
					scrollBeyondLastLine: false,
					padding: { top: 16, bottom: 16 },
					wordBasedSuggestions: assist ? 'off' : 'currentDocument',
					quickSuggestions: { other: true, comments: false, strings: false },
					suggest: { showWords: !assist },
					acceptSuggestionOnEnter: 'smart',
					fixedOverflowWidgets: true,
					...options,
				}}
			/>
			{prompt &&
				assist &&
				createPortal(
					<AssistPromptBar prompt={prompt} write={assist.write} onClose={closePrompt} />,
					prompt.node,
				)}
		</>
	);
}

interface AssistPrompt {
	node: HTMLElement;
	instance: editor.IStandaloneCodeEditor;
	/** The statement being rewritten, tracked while the text around it changes. */
	target: editor.IEditorDecorationsCollection;
	dispose: () => void;
}

/** Opens a prompt line above the selection, or above the statement the cursor is in. */
function openAssistPrompt(instance: editor.IStandaloneCodeEditor, monaco: Monaco): AssistPrompt | null {
	const model = instance.getModel();
	const selection = instance.getSelection();
	if (!model || !selection) {
		return null;
	}
	const range = selection.isEmpty() ? assistRange(model, selection.getStartPosition()) : selection;
	const target = instance.createDecorationsCollection([
		{ range, options: { isWholeLine: true, className: 'sql-assist-target' } },
	]);

	const node = document.createElement('div');
	node.style.width = `${Math.min(instance.getLayoutInfo().contentWidth - 24, PROMPT_MAX_WIDTH)}px`;
	node.style.height = `${PROMPT_HEIGHT}px`;
	const { ABOVE, BELOW } = monaco.editor.ContentWidgetPositionPreference;
	const widget: editor.IContentWidget = {
		getId: () => 'nao.sql-assist-prompt',
		getDomNode: () => node,
		getPosition: () => ({
			position: { lineNumber: range.startLineNumber, column: 1 },
			preference: [ABOVE, BELOW],
		}),
	};
	let zoneId = '';
	instance.changeViewZones((zones) => {
		zoneId = zones.addZone({
			afterLineNumber: range.startLineNumber - 1,
			heightInPx: PROMPT_HEIGHT,
			domNode: document.createElement('div'),
		});
	});
	instance.addContentWidget(widget);
	instance.render(true);

	return {
		node,
		instance,
		target,
		dispose: () => {
			target.clear();
			instance.removeContentWidget(widget);
			instance.changeViewZones((zones) => zones.removeZone(zoneId));
		},
	};
}

/** A cursor on an empty line asks for a new statement there; anywhere else it targets the statement it is in. */
function assistRange(model: editor.ITextModel, position: { lineNumber: number; column: number }): IRange {
	if (model.getLineContent(position.lineNumber).trim() === '') {
		return {
			startLineNumber: position.lineNumber,
			startColumn: position.column,
			endLineNumber: position.lineNumber,
			endColumn: position.column,
		};
	}
	const statement = findStatementAt(model.getValue(), model.getOffsetAt(position));
	const start = model.getPositionAt(statement.start);
	const end = model.getPositionAt(statement.end);
	return {
		startLineNumber: start.lineNumber,
		startColumn: start.column,
		endLineNumber: end.lineNumber,
		endColumn: end.column,
	};
}

function AssistPromptBar({
	prompt,
	write,
	onClose,
}: {
	prompt: AssistPrompt;
	write: SqlAssist['write'];
	onClose: () => void;
}) {
	const [text, setText] = useState('');
	const [isWriting, setIsWriting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const isEditing = Boolean(readTarget(prompt)?.sql.trim());

	useEffect(() => inputRef.current?.focus(), []);

	const submit = async () => {
		const target = readTarget(prompt);
		if (!text.trim() || !target || isWriting) {
			return;
		}
		setIsWriting(true);
		setError(null);
		try {
			const sql = await write({ prompt: text.trim(), sql: target.sql });
			replaceTarget(prompt, sql);
			onClose();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : 'Could not write the query');
			setIsWriting(false);
		}
	};

	return (
		<div
			className='flex items-center gap-2 rounded-lg border bg-background px-3 shadow-md'
			style={{ height: PROMPT_HEIGHT - 8 }}
		>
			{isWriting ? (
				<Loader2 className='size-3.5 shrink-0 animate-spin text-muted-foreground' />
			) : (
				<Sparkles className='size-3.5 shrink-0 text-primary' />
			)}
			<input
				ref={inputRef}
				value={text}
				onChange={(event) => setText(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === 'Enter') {
						event.preventDefault();
						void submit();
					} else if (event.key === 'Escape') {
						event.preventDefault();
						onClose();
					}
				}}
				disabled={isWriting}
				placeholder={isEditing ? 'Describe the change to this statement…' : 'Describe the query to write…'}
				className='min-w-0 flex-1 bg-transparent font-sans text-sm outline-none placeholder:text-muted-foreground'
			/>
			<p
				className={cn(
					'shrink-0 truncate font-sans text-[11px]',
					error ? 'text-destructive' : 'text-muted-foreground',
				)}
			>
				{error ?? (isWriting ? 'Writing…' : '↵ write · esc close')}
			</p>
		</div>
	);
}

function readTarget(prompt: AssistPrompt): { range: IRange; sql: string } | null {
	const range = prompt.target.getRange(0);
	const model = prompt.instance.getModel();
	return range && model ? { range, sql: model.getValueInRange(range) } : null;
}

/** One undo step, so ⌘Z brings the previous statement back. */
function replaceTarget(prompt: AssistPrompt, sql: string): void {
	const target = readTarget(prompt);
	if (!target) {
		return;
	}
	prompt.instance.pushUndoStop();
	prompt.instance.executeEdits('sql-assist', [{ range: target.range, text: sql, forceMoveMarkers: true }]);
	prompt.instance.pushUndoStop();
}

function useSqlEditorTheme(): string {
	const monaco = useMonaco();
	const editorTheme = useEditorTheme();
	const [isShikiReady, setIsShikiReady] = useState(false);

	useEffect(() => {
		if (!monaco) {
			return;
		}
		let isActive = true;
		setupSqlHighlighting(monaco).then(() => {
			if (isActive) {
				setIsShikiReady(true);
			}
		});
		return () => {
			isActive = false;
		};
	}, [monaco]);

	if (!isShikiReady) {
		return editorTheme;
	}
	return editorTheme === 'vs-dark' ? SQL_SHIKI_THEME.dark : SQL_SHIKI_THEME.light;
}

/** Monaco shares one completion provider between every SQL editor, so each editor's tables are looked up by its model. */
const tablesByModel = new WeakMap<editor.ITextModel, () => SqlCatalogTable[] | undefined>();
let isCompletionRegistered = false;

function registerSqlCompletion(monaco: Monaco): void {
	if (isCompletionRegistered) {
		return;
	}
	isCompletionRegistered = true;
	const kinds: Record<SqlSuggestionKind, languages.CompletionItemKind> = {
		column: monaco.languages.CompletionItemKind.Field,
		table: monaco.languages.CompletionItemKind.Struct,
		schema: monaco.languages.CompletionItemKind.Module,
		keyword: monaco.languages.CompletionItemKind.Keyword,
		function: monaco.languages.CompletionItemKind.Function,
	};
	monaco.languages.registerCompletionItemProvider('sql', {
		triggerCharacters: ['.', ' '],
		provideCompletionItems: (
			model: editor.ITextModel,
			position: Position,
			context: languages.CompletionContext,
		): languages.CompletionList => {
			const tables = tablesByModel.get(model)?.();
			const completion =
				tables &&
				completeSql(model.getValue(), model.getOffsetAt(position), tables, {
					isExplicit: context.triggerKind === monaco.languages.CompletionTriggerKind.Invoke,
				});
			if (!completion) {
				return { suggestions: [] };
			}
			const start = model.getPositionAt(completion.from);
			const range = {
				startLineNumber: start.lineNumber,
				startColumn: start.column,
				endLineNumber: position.lineNumber,
				endColumn: position.column,
			};
			return {
				incomplete: completion.isIncomplete,
				suggestions: completion.suggestions.map((suggestion, index) => ({
					label: suggestion.label,
					kind: kinds[suggestion.kind],
					detail: suggestion.detail,
					insertText: suggestion.kind === 'function' ? `${suggestion.insertText}($0)` : suggestion.insertText,
					insertTextRules:
						suggestion.kind === 'function'
							? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
							: undefined,
					sortText: String(index).padStart(5, '0'),
					range,
				})),
			};
		},
	});
}
