// @vitest-environment jsdom

import { getDefaultModelId } from '@nao/backend/provider-meta';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openDropdownMenu } from '../../helpers/dropdown-menu';
import type * as ReactQuery from '@tanstack/react-query';
import { LlmProvidersSection } from '@/components/settings/llm-providers-section';
import { useLlmProviders } from '@/hooks/use-llm-providers';
import { usePermissions } from '@/hooks/use-permissions';

vi.mock('@tanstack/react-query', async (importOriginal) => ({
	...(await importOriginal<typeof ReactQuery>()),
	useQuery: vi.fn(() => ({ data: undefined })),
}));

vi.mock('@/hooks/use-llm-providers', () => ({ useLlmProviders: vi.fn() }));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: vi.fn() }));
vi.mock('@/main', () => ({
	trpc: {
		account: {
			getManagedCreditStatus: { queryOptions: vi.fn(() => ({})) },
			getCreditSummary: { queryOptions: vi.fn(() => ({})) },
		},
	},
}));
vi.mock('@/components/settings/llm-access-mode-control', () => ({
	LlmAccessModeSummary: () => null,
}));

type LlmProvidersState = ReturnType<typeof useLlmProviders>;

describe('LlmProvidersSection', () => {
	afterEach(cleanup);

	it('preserves an ENV credential stored name while editing', () => {
		mockLlmProviders({
			projectConfigs: [
				{
					id: 'openai-env',
					provider: 'openai',
					name: 'OpenAI (ENV)',
					credentialSource: 'env',
					apiKeyPreview: null,
					credentialPreviews: null,
					enabledModels: [],
					customModels: [],
					modelSettings: {},
					baseUrl: null,
					createdAt: new Date(0),
					updatedAt: new Date(0),
					availableModels: [],
				},
			],
			envProviders: ['openai'],
			takenConfigNames: ['OpenAI', 'OpenAI (ENV)'],
			editingState: {
				provider: 'openai',
				configId: 'openai-env',
				configName: 'OpenAI (ENV)',
				isEditing: true,
				inheritedKeySource: 'env',
				initialValues: {
					enabledModels: [],
					customModels: [],
					modelSettings: {},
					baseUrl: '',
				},
			},
		});

		render(<LlmProvidersSection isAdmin={true} />);

		expect((screen.getByLabelText(/Credential name/) as HTMLInputElement).value).toBe('OpenAI (ENV)');
	});

	it('starts adding the provider picked from the add provider menu', () => {
		const providers = mockLlmProviders({ availableProvidersToAdd: ['openai', 'openrouter'] });

		render(<LlmProvidersSection isAdmin={true} />);
		openDropdownMenu('Add provider');
		fireEvent.click(screen.getByRole('menuitem', { name: 'OpenRouter' }));

		expect(providers.handleSelectProvider).toHaveBeenCalledWith('openrouter');
	});

	it('shows the default model of a provider without enabled models by its name', () => {
		mockLlmProviders({
			unconfiguredEnvProviders: ['anthropic'],
			getModelDisplayName: (_provider, modelId) => `Display ${modelId}`,
		});

		const defaultModelId = getDefaultModelId('anthropic')!;

		render(<LlmProvidersSection isAdmin={true} />);

		expect(screen.getByTitle(defaultModelId).textContent).toBe(`Display ${defaultModelId}default`);
	});
});

function mockLlmProviders(overrides: Partial<LlmProvidersState>) {
	vi.mocked(usePermissions).mockReturnValue({ isOrgAdmin: false } as ReturnType<typeof usePermissions>);
	const providers: LlmProvidersState = {
		projectConfigs: [],
		configProviders: [],
		envProviders: [],
		envBaseUrls: {},
		availableProvidersToAdd: [],
		takenConfigNames: [],
		unconfiguredEnvProviders: [],
		unconfiguredConfigProviders: [],
		currentModels: [],
		isLoaded: true,
		editingState: null,
		upsertPending: false,
		upsertError: null,
		deletePending: false,
		handleSubmit: vi.fn(),
		handleCancel: vi.fn(),
		handleEditConfig: vi.fn(),
		handleOverrideConfigProvider: vi.fn(),
		handleDeleteConfig: vi.fn(),
		handleSelectProvider: vi.fn(),
		handleConfigureEnvProvider: vi.fn(),
		handleEditProvider: vi.fn(),
		getModelDisplayName: vi.fn(),
		...overrides,
	};
	vi.mocked(useLlmProviders).mockReturnValue(providers);
	return providers;
}
