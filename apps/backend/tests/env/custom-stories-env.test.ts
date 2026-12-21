import { vi } from 'vitest';

import { describeDeprecatedEnvVariableMigration } from '../helpers/deprecated-env-variable';

vi.mock('dotenv', () => ({
	default: { config: vi.fn() },
}));

describeDeprecatedEnvVariableMigration({
	title: 'Custom stories flag environment migration',
	canonicalName: 'CUSTOM_STORIES_ENABLED',
	deprecatedName: 'BETA_CUSTOM_STORIES_ENABLED',
	canonicalValue: 'false',
	deprecatedValue: 'false',
	ignoredDeprecatedValue: 'true',
	parse: (value) => value === 'true',
});
