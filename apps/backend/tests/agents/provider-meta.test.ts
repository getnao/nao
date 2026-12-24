import { describe, expect, it } from 'vitest';

import {
	findBedrockGeoTwin,
	getDefaultMaxOutputTokens,
	getModelCapabilities,
	getModelParameterSpec,
	isAnthropicApiModel,
} from '../../src/agents/provider-meta';
import type { ParamControl } from '../../src/types/llm';
import { BEDROCK_GPT6_MODEL_IDS } from '../helpers/bedrock-model-ids';

describe('isAnthropicApiModel', () => {
	it('matches all direct Anthropic models', () => {
		expect(isAnthropicApiModel('anthropic', 'claude-sonnet-4-6')).toBe(true);
		expect(isAnthropicApiModel('anthropic', 'any-custom-id')).toBe(true);
	});

	it('matches Claude on Vertex but not Gemini on Vertex', () => {
		expect(isAnthropicApiModel('vertex', 'claude-sonnet-4-6')).toBe(true);
		expect(isAnthropicApiModel('vertex', 'gemini-3-flash-preview')).toBe(false);
	});

	it('matches Claude on Bedrock but not other Bedrock models', () => {
		expect(isAnthropicApiModel('bedrock', 'us.anthropic.claude-sonnet-4-6')).toBe(true);
		expect(isAnthropicApiModel('bedrock', 'deepseek.v3.2')).toBe(false);
	});

	it('does not match other providers, even for Claude model ids', () => {
		expect(isAnthropicApiModel('openai', 'gpt-5.5')).toBe(false);
		expect(isAnthropicApiModel('openrouter', 'anthropic/claude-sonnet-4.5')).toBe(false);
	});
});

describe('getModelCapabilities', () => {
	it('returns the declared capabilities for known models', () => {
		expect(getModelCapabilities('anthropic', 'claude-sonnet-4-6')).toMatchObject({
			thinking: 'adaptive',
			sampling: true,
			topK: false,
		});
		expect(getModelCapabilities('anthropic', 'claude-sonnet-4-5')).toMatchObject({
			thinking: 'budget',
			topK: true,
		});
		expect(getModelCapabilities('openai', 'gpt-5.5')).toMatchObject({ thinking: 'adaptive', sampling: false });
		expect(getModelCapabilities('openai', 'gpt-4.1')).toMatchObject({ thinking: 'none', sampling: true });
	});

	it('falls back to adaptive thinking for custom Anthropic models', () => {
		expect(getModelCapabilities('anthropic', 'claude-future-6')).toMatchObject({
			thinking: 'adaptive',
			sampling: true,
			topK: false,
		});
	});

	it('falls back to reasoning capabilities for custom OpenAI models', () => {
		expect(getModelCapabilities('openai', 'custom-model')).toMatchObject({
			thinking: 'adaptive',
			sampling: false,
			topK: false,
		});
	});

	it('falls back to reasoning plus sampling for custom Azure deployments', () => {
		expect(getModelCapabilities('azure', 'my-deployment')).toMatchObject({
			thinking: 'adaptive',
			sampling: true,
			topK: false,
		});
	});

	it('falls back to level-based thinking for custom Google models', () => {
		expect(getModelCapabilities('google', 'gemini-future')).toMatchObject({
			thinking: 'adaptive',
			sampling: true,
			topK: true,
		});
	});

	it('falls back per model family for custom Vertex models', () => {
		expect(getModelCapabilities('vertex', 'claude-custom')).toMatchObject({ thinking: 'adaptive', topK: false });
		expect(getModelCapabilities('vertex', 'gemini-custom')).toMatchObject({ thinking: 'adaptive', topK: true });
	});

	it('falls back to effort-based reasoning for custom OpenRouter models', () => {
		expect(getModelCapabilities('openrouter', 'some/custom-model')).toMatchObject({
			thinking: 'adaptive',
			sampling: true,
			topK: true,
		});
	});

	it('falls back to sampling-only for custom Mistral and Ollama models', () => {
		expect(getModelCapabilities('mistral', 'custom-mistral')).toMatchObject({ thinking: 'none', sampling: true });
		expect(getModelCapabilities('ollama', 'custom:1b')).toMatchObject({
			thinking: 'none',
			sampling: true,
			topK: true,
		});
	});

	it('falls back per provider for the OpenAI-compatible endpoints', () => {
		expect(getModelCapabilities('qwen', 'qwen-custom')).toMatchObject({ thinking: 'budget', topK: false });
		expect(getModelCapabilities('minimax', 'MiniMax-Custom')).toMatchObject({ thinking: 'none', sampling: true });
		expect(getModelCapabilities('moonshot', 'kimi-custom')).toMatchObject({ thinking: 'adaptive', sampling: true });
		expect(getModelCapabilities('meta', 'muse-spark-1.2')).toMatchObject({
			thinking: 'adaptive',
			effortOptions: ['off', 'minimal', 'low', 'medium', 'high'],
		});
		for (const provider of ['openaiCompatible', 'databricks'] as const) {
			expect(getModelCapabilities(provider, 'my-model')).toMatchObject({
				thinking: 'adaptive',
				sampling: true,
				topK: false,
			});
		}
	});

	it('falls back per model family for custom Bedrock models', () => {
		expect(getModelCapabilities('bedrock', 'anthropic.claude-3-7-sonnet')).toMatchObject({
			thinking: 'budget',
			topK: true,
		});
		expect(getModelCapabilities('bedrock', 'meta.llama4')).toMatchObject({ thinking: 'none', sampling: true });
	});

	it('uses adaptive thinking for Claude 5.x on Bedrock', () => {
		for (const modelId of [
			'global.anthropic.claude-opus-5-5',
			'us.anthropic.claude-opus-5-5',
			'global.anthropic.claude-sonnet-5-5',
			'us.anthropic.claude-sonnet-5-5',
			'global.anthropic.claude-sonnet-5',
			'us.anthropic.claude-sonnet-5',
		]) {
			expect(getModelCapabilities('bedrock', modelId)).toMatchObject({ thinking: 'adaptive', topK: false });
		}
	});

	it('gives unlisted geo-prefixed Bedrock ids the capabilities of their listed twin', () => {
		for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-5']) {
			const twin = getModelCapabilities('bedrock', `us.anthropic.${model}`);
			for (const geo of ['eu', 'apac', 'us-gov']) {
				expect(getModelCapabilities('bedrock', `${geo}.anthropic.${model}`)).toEqual(twin);
			}
		}
		expect(getModelCapabilities('bedrock', 'eu.anthropic.claude-sonnet-5-5')).toMatchObject({
			thinking: 'adaptive',
			effortOptions: expect.any(Array),
		});
	});

	it('applies the geo twin lookup to non-Anthropic Bedrock ids too', () => {
		const twin = getModelCapabilities('bedrock', 'us.openai.gpt-6-sol');
		expect(twin).toBeDefined();
		expect(getModelCapabilities('bedrock', 'eu.openai.gpt-6-sol')).toEqual(twin);
	});

	it('prefers the us. twin and falls back to the global. twin', () => {
		const usTwin = { id: 'us.anthropic.claude-a' };
		const globalTwin = { id: 'global.anthropic.claude-a' };
		const globalOnly = { id: 'global.anthropic.claude-b' };
		const models = [globalTwin, usTwin, globalOnly];

		expect(findBedrockGeoTwin(models, 'eu.anthropic.claude-a')).toBe(usTwin);
		expect(findBedrockGeoTwin(models, 'eu.anthropic.claude-b')).toBe(globalOnly);
		expect(findBedrockGeoTwin(models, 'eu.anthropic.claude-c')).toBeUndefined();
	});

	it('keeps the budget fallback for geo-prefixed Bedrock ids with no listed twin', () => {
		expect(getModelCapabilities('bedrock', 'eu.anthropic.claude-future-9')).toMatchObject({ thinking: 'budget' });
	});
});

describe('getDefaultMaxOutputTokens', () => {
	it.each([
		['anthropic', 'claude-haiku-5-5', 32_000],
		['anthropic', 'claude-haiku-4-5', 32_000],
		['bedrock', 'us.anthropic.claude-sonnet-5-5', 32_000],
		['bedrock', 'apac.anthropic.claude-sonnet-5-5', 32_000],
		['bedrock', 'us.openai.gpt-6-luna', 32_000],
		['vertex', 'claude-sonnet-4-6', 32_000],
		['openai', 'gpt-6-luna', 32_000],
		['google', 'gemini-2.5-flash', 32_000],
		['openai', 'gpt-4o', undefined],
		['google', 'gemini-2.0-flash', undefined],
		['anthropic', 'my-claude', undefined],
		['vertex', 'claude-custom', undefined],
		['bedrock', 'my.claude-custom', undefined],
		['openaiCompatible', 'my-model', undefined],
		['ollama', 'llama3.2:3b', undefined],
	] as const)('gives %s %s a default of %s', (provider, modelId, expected) => {
		expect(getDefaultMaxOutputTokens(provider, modelId)).toBe(expected);
	});
});

describe('getModelParameterSpec', () => {
	it.each(BEDROCK_GPT6_MODEL_IDS)('omits unsupported sampling controls for %s', (modelId) => {
		const keys = getModelParameterSpec('bedrock', modelId).map((c) => c.key);

		expect(keys).not.toContain('temperature');
		expect(keys).not.toContain('topP');
		expect(keys).not.toContain('serviceTier');
		expect(keys).toContain('maxOutputTokens');
	});

	function controlByKey(controls: ParamControl[], key: string) {
		return controls.find((c) => c.key === key);
	}

	it('derives effort + exclusive sampling controls for adaptive Claude', () => {
		const controls = getModelParameterSpec('anthropic', 'claude-sonnet-4-6');

		expect(controls.map((c) => c.key)).toEqual([
			'reasoningEffort',
			'temperature',
			'topP',
			'maxOutputTokens',
			'parallelToolCalls',
			'sendReasoning',
			'speed',
			'inferenceGeo',
			'thinkingDisplay',
		]);
		expect(controlByKey(controls, 'reasoningEffort')).toMatchObject({
			kind: 'effort',
			options: ['off', 'low', 'medium', 'high', 'max'],
		});
		expect(controlByKey(controls, 'thinkingDisplay')).toMatchObject({
			kind: 'select',
			options: ['omitted', 'updates', 'summarized'],
		});
		expect(controlByKey(controls, 'temperature')).toMatchObject({ max: 1, group: 'sampling' });
		expect(controlByKey(controls, 'topP')).toMatchObject({ group: 'sampling', exclusiveWith: 'temperature' });
		expect(controlByKey(controls, 'speed')).toMatchObject({ kind: 'select', options: ['standard', 'fast'] });
	});

	it('derives a budget control and topK for legacy Claude', () => {
		const controls = getModelParameterSpec('anthropic', 'claude-sonnet-4-5');

		expect(controls.map((c) => c.key)).toEqual([
			'thinkingBudgetTokens',
			'temperature',
			'topP',
			'topK',
			'maxOutputTokens',
			'parallelToolCalls',
			'sendReasoning',
			'speed',
			'inferenceGeo',
		]);
		expect(controlByKey(controls, 'thinkingBudgetTokens')).toMatchObject({
			kind: 'number',
			min: 1024,
			lessThan: 'maxOutputTokens',
		});
		expect(controlByKey(controls, 'topK')).toMatchObject({ group: 'sampling' });
	});

	it('bounds the Gemini 2.5 thinking budget control to each model API range', () => {
		const pro = getModelParameterSpec('google', 'gemini-2.5-pro');
		const flash = getModelParameterSpec('google', 'gemini-2.5-flash');

		expect(controlByKey(pro, 'thinkingBudgetTokens')).toMatchObject({ min: 1024, max: 32_768 });
		expect(controlByKey(flash, 'thinkingBudgetTokens')).toMatchObject({ min: 1024, max: 24_576 });
		expect(controlByKey(pro, 'thinkingBudgetTokens')).not.toHaveProperty('lessThan');
	});

	it('drops the Anthropic-first-party extras for Claude on Vertex', () => {
		const listed = getModelParameterSpec('vertex', 'claude-sonnet-4-6');
		const custom = getModelParameterSpec('vertex', 'claude-custom-model');

		for (const controls of [listed, custom]) {
			const keys = controls.map((c) => c.key);
			expect(keys).not.toContain('speed');
			expect(keys).not.toContain('inferenceGeo');
			expect(keys).toContain('parallelToolCalls');
			expect(keys).toContain('sendReasoning');
		}
	});

	it('exposes effort, verbosity and tool/tier options for OpenAI reasoning models', () => {
		const controls = getModelParameterSpec('openai', 'gpt-5.5');

		expect(controls.map((c) => c.key)).toEqual([
			'reasoningEffort',
			'maxOutputTokens',
			'textVerbosity',
			'reasoningSummary',
			'parallelToolCalls',
			'maxToolCalls',
			'serviceTier',
		]);
		expect(controlByKey(controls, 'reasoningEffort')).toMatchObject({
			options: ['off', 'minimal', 'low', 'medium', 'high'],
		});
		expect(controlByKey(controls, 'serviceTier')).toMatchObject({
			kind: 'select',
			options: ['auto', 'default', 'flex', 'priority'],
		});
	});

	it('offers the wider GPT-5.6 effort scale, without minimal', () => {
		const controls = getModelParameterSpec('openai', 'gpt-5.6-sol');

		expect(controlByKey(controls, 'reasoningEffort')).toMatchObject({
			options: ['off', 'low', 'medium', 'high', 'max'],
		});
	});

	it('exposes the full effort surface for custom OpenAI models', () => {
		const controls = getModelParameterSpec('openai', 'gpt-6-codex-max');

		expect(controlByKey(controls, 'reasoningEffort')).toMatchObject({
			options: ['off', 'minimal', 'low', 'medium', 'high', 'max'],
		});
	});

	it('exposes ungrouped sampling with temperature up to 2 for non-Claude models', () => {
		const controls = getModelParameterSpec('openai', 'gpt-4.1');

		expect(controls.map((c) => c.key)).toEqual([
			'temperature',
			'topP',
			'maxOutputTokens',
			'parallelToolCalls',
			'maxToolCalls',
			'serviceTier',
		]);
		expect(controlByKey(controls, 'temperature')).toMatchObject({ max: 2 });
		expect(controlByKey(controls, 'temperature')).not.toHaveProperty('group');
		expect(controlByKey(controls, 'topP')).not.toHaveProperty('exclusiveWith');
	});

	it('exposes the full control set for Gemini', () => {
		const controls = getModelParameterSpec('google', 'gemini-3.1-pro-preview');

		expect(controls.map((c) => c.key)).toEqual([
			'reasoningEffort',
			'temperature',
			'topP',
			'topK',
			'maxOutputTokens',
			'includeThoughts',
			'safetyThreshold',
			'mediaResolution',
			'serviceTier',
		]);
		expect(controlByKey(controls, 'reasoningEffort')).toMatchObject({
			options: ['off', 'low', 'medium', 'high'],
		});
		expect(controlByKey(controls, 'includeThoughts')).toMatchObject({ kind: 'boolean' });
	});

	it('hides the sampling controls Gemini 4 Neon ignores', () => {
		const controls = getModelParameterSpec('google', 'gemini-4-neon');

		expect(controls.map((c) => c.key)).toEqual([
			'reasoningEffort',
			'maxOutputTokens',
			'includeThoughts',
			'safetyThreshold',
			'mediaResolution',
			'serviceTier',
		]);
		expect(controlByKey(controls, 'reasoningEffort')).toMatchObject({
			options: ['off', 'low', 'medium', 'high'],
		});
	});

	it('offers minimal only on Gemini models that accept it', () => {
		const flash = getModelParameterSpec('google', 'gemini-3-flash-preview');
		const custom = getModelParameterSpec('google', 'gemini-9-experimental');

		expect(controlByKey(flash, 'reasoningEffort')).toMatchObject({
			options: ['off', 'minimal', 'low', 'medium', 'high'],
		});
		expect(controlByKey(custom, 'reasoningEffort')).toMatchObject({ options: ['off', 'low', 'high'] });
	});

	it('marks integer-only params and leaves float params unmarked', () => {
		const controls = getModelParameterSpec('anthropic', 'claude-sonnet-4-5');

		expect(controlByKey(controls, 'thinkingBudgetTokens')).toMatchObject({ integer: true });
		expect(controlByKey(controls, 'topK')).toMatchObject({ integer: true });
		expect(controlByKey(controls, 'maxOutputTokens')).toMatchObject({ integer: true });
		expect(controlByKey(controls, 'temperature')).not.toHaveProperty('integer');
		expect(controlByKey(controls, 'topP')).not.toHaveProperty('integer');
	});

	it('applies the Claude sampling rules to Claude on Bedrock', () => {
		const controls = getModelParameterSpec('bedrock', 'us.anthropic.claude-sonnet-4-6');

		expect(controlByKey(controls, 'temperature')).toMatchObject({ max: 1, group: 'sampling' });
		expect(controlByKey(controls, 'topP')).toMatchObject({ exclusiveWith: 'temperature' });
	});

	it('uses the provider-specific service tier vocabulary', () => {
		const bedrock = getModelParameterSpec('bedrock', 'us.anthropic.claude-sonnet-4-6');
		const google = getModelParameterSpec('google', 'gemini-3.1-pro-preview');

		expect(controlByKey(bedrock, 'serviceTier')).toMatchObject({
			kind: 'select',
			options: ['default', 'reserved', 'priority', 'flex'],
		});
		expect(controlByKey(google, 'serviceTier')).toMatchObject({
			kind: 'select',
			options: ['standard', 'flex', 'priority'],
		});
	});

	it('derives the Gemini safety and media select options from their schemas', () => {
		const controls = getModelParameterSpec('google', 'gemini-3.1-pro-preview');

		expect(controlByKey(controls, 'safetyThreshold')).toMatchObject({
			kind: 'select',
			options: [
				'HARM_BLOCK_THRESHOLD_UNSPECIFIED',
				'BLOCK_LOW_AND_ABOVE',
				'BLOCK_MEDIUM_AND_ABOVE',
				'BLOCK_ONLY_HIGH',
				'BLOCK_NONE',
				'OFF',
			],
		});
		expect(controlByKey(controls, 'mediaResolution')).toMatchObject({
			kind: 'select',
			options: [
				'MEDIA_RESOLUTION_UNSPECIFIED',
				'MEDIA_RESOLUTION_LOW',
				'MEDIA_RESOLUTION_MEDIUM',
				'MEDIA_RESOLUTION_HIGH',
			],
		});
	});

	it('derives boolean and number controls for the Mistral extras', () => {
		const controls = getModelParameterSpec('mistral', 'mistral-medium-latest');

		expect(controls.map((c) => c.key)).toEqual([
			'temperature',
			'topP',
			'maxOutputTokens',
			'safePrompt',
			'parallelToolCalls',
			'documentImageLimit',
			'documentPageLimit',
		]);
		expect(controlByKey(controls, 'safePrompt')).toMatchObject({ kind: 'boolean' });
		expect(controlByKey(controls, 'parallelToolCalls')).toMatchObject({ kind: 'boolean' });
		expect(controlByKey(controls, 'documentImageLimit')).toMatchObject({ kind: 'number', min: 1 });
		expect(controlByKey(controls, 'documentPageLimit')).toMatchObject({ kind: 'number', min: 1 });
	});

	it('derives the control set of the OpenAI-compatible providers, which never expose topK', () => {
		const qwen = getModelParameterSpec('qwen', 'qwen3.7-plus');
		const minimax = getModelParameterSpec('minimax', 'MiniMax-M3');
		const moonshot = getModelParameterSpec('moonshot', 'kimi-k3');

		expect(qwen.map((c) => c.key)).toEqual(['thinkingBudgetTokens', 'temperature', 'topP', 'maxOutputTokens']);
		expect(minimax.map((c) => c.key)).toEqual(['temperature', 'topP', 'maxOutputTokens', 'serviceTier']);
		expect(moonshot.map((c) => c.key)).toEqual(['reasoningEffort', 'temperature', 'topP', 'maxOutputTokens']);
		expect(controlByKey(minimax, 'serviceTier')).toMatchObject({ options: ['standard', 'priority'] });
		expect(controlByKey(moonshot, 'reasoningEffort')).toMatchObject({ options: ['off', 'low', 'high', 'max'] });
	});

	it('offers both reasoning and sampling on a user-declared OpenAI-compatible endpoint', () => {
		const controls = getModelParameterSpec('openaiCompatible', 'my-model');

		expect(controls.map((c) => c.key)).toEqual(['reasoningEffort', 'temperature', 'topP', 'maxOutputTokens']);
		expect(controlByKey(controls, 'reasoningEffort')).toMatchObject({
			options: ['off', 'minimal', 'low', 'medium', 'high'],
		});
	});

	it('derives the temperature bound from each model capability', () => {
		const mistral = getModelParameterSpec('mistral', 'mistral-medium-latest');
		const bedrockDeepseek = getModelParameterSpec('bedrock', 'deepseek.v3.2');
		const gemini = getModelParameterSpec('google', 'gemini-3.1-pro-preview');

		expect(controlByKey(mistral, 'temperature')).toMatchObject({ max: 1.5, placeholder: '0 – 1.5' });
		expect(controlByKey(bedrockDeepseek, 'temperature')).toMatchObject({ max: 1 });
		expect(controlByKey(gemini, 'temperature')).toMatchObject({ max: 2 });
	});

	it('keeps Top P above zero for Muse, which rejects 0', () => {
		const muse = getModelParameterSpec('meta', 'muse-spark-1.3');
		const gemini = getModelParameterSpec('google', 'gemini-3.1-pro-preview');

		expect(controlByKey(muse, 'topP')).toMatchObject({ min: 0.05, placeholder: '0.05 – 1' });
		expect(controlByKey(gemini, 'topP')).toMatchObject({ min: 0, placeholder: '0 – 1' });
	});
});
