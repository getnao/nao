import { formatLocaleText, LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useEffect, useRef, useState } from 'react';
import { ModelParametersFields } from './model-parameters-fields';
import { useModelParameters } from './use-model-parameters';
import { OPENAI_COMPATIBLE_MANAGED_REQUEST_FIELDS } from '@nao/backend/llm';
import type { CustomModelMetadata, ModelInferenceSettings } from '@nao/backend/llm';
import { providerKind } from '@nao/shared/types';
import type { LlmProvider } from '@nao/shared/types';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

interface CustomModelDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	provider: LlmProvider;
	modelId: string;
	value: CustomModelMetadata | undefined;
	onSave: (metadata: CustomModelMetadata) => void;
	parametersValue?: ModelInferenceSettings;
	onSaveParameters?: (settings: ModelInferenceSettings) => void;
}

type CostKey = 'inputNoCache' | 'inputCacheRead' | 'inputCacheWrite' | 'output';

const COST_FIELDS: { key: CostKey; label: string; hint: string }[] = [
	{ key: 'inputNoCache', label: 'Input', hint: 'Uncached input tokens' },
	{ key: 'output', label: 'Output', hint: 'Generated tokens' },
	{ key: 'inputCacheRead', label: 'Cache read', hint: 'Cached input tokens read' },
	{ key: 'inputCacheWrite', label: 'Cache write', hint: 'Cached input tokens written' },
];

export function CustomModelDialog({
	open,
	onOpenChange,
	provider,
	modelId,
	value,
	onSave,
	parametersValue,
	onSaveParameters,
}: CustomModelDialogProps) {
	const { t } = useLocale();
	const isOpenAICompatible = providerKind(provider) === 'openaiCompatible';
	const parameters = useModelParameters({ provider, modelId, open, value: parametersValue });
	const supportsModelParameters = parameters.controls.length > 0;
	const [displayName, setDisplayName] = useState('');
	const [costs, setCosts] = useState<Record<CostKey, string>>({
		inputNoCache: '',
		inputCacheRead: '',
		inputCacheWrite: '',
		output: '',
	});
	const [contextWindow, setContextWindow] = useState('');
	const [customOptionsText, setCustomOptionsText] = useState('');
	const wasOpenRef = useRef(false);
	const customOptionsResult = isOpenAICompatible
		? parseOpenAICompatibleOptions(customOptionsText, t)
		: { options: undefined, error: undefined };
	const hasErrors = parameters.hasErrors || customOptionsResult.error !== undefined;

	useEffect(() => {
		const justOpened = open && !wasOpenRef.current;
		wasOpenRef.current = open;
		if (!justOpened) {
			return;
		}
		setDisplayName(value?.displayName ?? '');
		setCosts({
			inputNoCache: formatCost(value?.costPerM?.inputNoCache),
			inputCacheRead: formatCost(value?.costPerM?.inputCacheRead),
			inputCacheWrite: formatCost(value?.costPerM?.inputCacheWrite),
			output: formatCost(value?.costPerM?.output),
		});
		setContextWindow(String(value?.contextWindow ?? ''));
		setCustomOptionsText(formatOpenAICompatibleOptions(parametersValue?.openaiCompatibleOptions));
	}, [open, value, parametersValue]);

	const handleSave = () => {
		if (hasErrors) {
			return;
		}
		const costPerM = buildCostPerM(costs);
		const trimmedName = displayName.trim();
		onSave({
			id: modelId,
			displayName: trimmedName || undefined,
			costPerM,
			contextWindow: parseContextWindow(contextWindow),
		});
		if (onSaveParameters && (supportsModelParameters || isOpenAICompatible)) {
			const settings = parameters.buildSettings();
			if (isOpenAICompatible && customOptionsResult.options) {
				settings.openaiCompatibleOptions = customOptionsResult.options;
			} else {
				delete settings.openaiCompatibleOptions;
			}
			onSaveParameters(settings);
		}
		onOpenChange(false);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className='sm:max-w-md'>
				<DialogHeader>
					<DialogTitle><LocalizedText text={"Custom model settings"} /></DialogTitle>
					<DialogDescription className='font-mono text-xs break-all'>{modelId}</DialogDescription>
				</DialogHeader>

				<div className='grid gap-4'>
					<div className='grid gap-2'>
						<label htmlFor='custom-model-display-name' className='text-sm font-medium text-foreground'><LocalizedText text={"Display name"} /><span className='text-muted-foreground font-normal ml-1'><LocalizedText text={"(optional)"} /></span>
						</label>
						<Input
							id='custom-model-display-name'
							placeholder={modelId}
							value={displayName}
							onChange={(e) => setDisplayName(e.target.value)}
						/>
					</div>

					<div className='grid gap-2'>
						<div className='flex items-baseline justify-between'>
							<span className='text-sm font-medium text-foreground'><LocalizedText text={"Token cost"} /></span>
							<span className='text-xs text-muted-foreground'><LocalizedText text={"USD / 1M tokens"} /></span>
						</div>
						<div className='grid grid-cols-2 gap-3'>
							{COST_FIELDS.map((field) => (
								<div key={field.key} className='grid gap-1'>
									<label
										htmlFor={`custom-model-cost-${field.key}`}
										className='text-xs font-medium text-muted-foreground'
									>
										{field.label}
									</label>
									<div className='relative'>
										<span className='absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground'>
											$
										</span>
										<Input
											id={`custom-model-cost-${field.key}`}
											type='number'
											inputMode='decimal'
											step='0.01'
											min='0'
											placeholder={t("0")}
											className='pl-6'
											value={costs[field.key]}
											onChange={(e) =>
												setCosts((prev) => ({ ...prev, [field.key]: e.target.value }))
											}
										/>
									</div>
								</div>
							))}
						</div>
						<p className='text-xs text-muted-foreground'><LocalizedText text={"Leave a field empty to skip cost tracking for that token type."} /></p>
					</div>

					<div className='grid gap-2'>
						<div className='flex items-baseline justify-between'>
							<label
								htmlFor='custom-model-context-window'
								className='text-sm font-medium text-foreground'
							><LocalizedText text={"Context window"} /><span className='text-muted-foreground font-normal ml-1'><LocalizedText text={"(optional)"} /></span>
							</label>
							<span className='text-xs text-muted-foreground'><LocalizedText text={"Tokens"} /></span>
						</div>
						<Input
							id='custom-model-context-window'
							type='number'
							inputMode='numeric'
							step='1000'
							min='1'
							placeholder={t("200000")}
							value={contextWindow}
							onChange={(e) => setContextWindow(e.target.value)}
						/>
						<p className='text-xs text-muted-foreground'><LocalizedText text={"Set it for a model nao does not know, such as one routed through a gateway. It decides when a chat is compacted."} /></p>
					</div>

					{supportsModelParameters && (
						<div className='grid gap-2 border-t border-border pt-4'>
							<span className='text-sm font-medium text-foreground'><LocalizedText text={"Model parameters"} /></span>
							<ModelParametersFields
								controls={parameters.controls}
								values={parameters.values}
								errors={parameters.errors}
								onValueChange={parameters.setValue}
							/>
						</div>
					)}
					{isOpenAICompatible && (
						<div className='grid gap-2 border-t border-border pt-4'>
							<label htmlFor='custom-model-request-options' className='text-sm font-medium text-foreground'>
								<LocalizedText text={"Additional request body fields (JSON)"} />
							</label>
							<Textarea
								id='custom-model-request-options'
								value={customOptionsText}
								onChange={(event) => setCustomOptionsText(event.target.value)}
								placeholder={'{\n  "enable_thinking": true\n}'}
								rows={6}
								spellCheck={false}
								aria-invalid={customOptionsResult.error !== undefined}
								className='font-mono text-xs'
							/>
							{customOptionsResult.error ? (
								<p role='alert' className='text-xs text-destructive'>{customOptionsResult.error}</p>
							) : (
								<p className='text-xs text-muted-foreground'>
									<LocalizedText text={"Add provider-specific fields to the OpenAI-compatible request body. nao keeps control of the model, messages, tools, streaming and response format."} />
								</p>
							)}
						</div>
					)}
				</div>

				<div className='flex justify-end gap-2 pt-2'>
					<Button variant='ghost' size='sm' onClick={() => onOpenChange(false)} type='button'><LocalizedText text={"Cancel"} /></Button>
					<Button size='sm' onClick={handleSave} type='button' disabled={hasErrors}><LocalizedText text={"Save"} /></Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

type OpenAICompatibleOptions = NonNullable<ModelInferenceSettings['openaiCompatibleOptions']>;

function parseOpenAICompatibleOptions(
	text: string,
	t: (text: string) => string,
): { options: OpenAICompatibleOptions | undefined; error: string | undefined } {
	if (!text.trim()) {
		return { options: undefined, error: undefined };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return { options: undefined, error: t('Enter valid JSON.') };
	}

	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		return { options: undefined, error: t('Enter a JSON object.') };
	}

	const reservedFields = Object.keys(parsed).filter((key) =>
		OPENAI_COMPATIBLE_MANAGED_REQUEST_FIELDS.includes(
			key.toLowerCase() as (typeof OPENAI_COMPATIBLE_MANAGED_REQUEST_FIELDS)[number],
		),
	);
	if (reservedFields.length > 0) {
		return {
			options: undefined,
			error: formatLocaleText(t, 'Remove nao-managed fields from the JSON: {0}', [reservedFields.join(', ')]),
		};
	}

	return { options: parsed as OpenAICompatibleOptions, error: undefined };
}

function formatOpenAICompatibleOptions(options: OpenAICompatibleOptions | undefined): string {
	return options && Object.keys(options).length > 0 ? JSON.stringify(options, null, 2) : '';
}

function formatCost(value: number | undefined): string {
	if (value === undefined || Number.isNaN(value)) {
		return '';
	}
	return String(value);
}

function parseCost(value: string): number | undefined {
	const trimmed = value.trim();
	if (!trimmed) {
		return undefined;
	}
	const parsed = Number(trimmed);
	if (!Number.isFinite(parsed) || parsed < 0) {
		return undefined;
	}
	return parsed;
}

function parseContextWindow(value: string): number | undefined {
	const parsed = Number(value.trim());
	return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function buildCostPerM(costs: Record<CostKey, string>): CustomModelMetadata['costPerM'] {
	const parsed: NonNullable<CustomModelMetadata['costPerM']> = {
		inputNoCache: parseCost(costs.inputNoCache),
		inputCacheRead: parseCost(costs.inputCacheRead),
		inputCacheWrite: parseCost(costs.inputCacheWrite),
		output: parseCost(costs.output),
	};
	const hasAny = Object.values(parsed).some((v) => v !== undefined);
	return hasAny ? parsed : undefined;
}
