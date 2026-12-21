import { vi } from 'vitest';

import { describeDeprecatedEnvVariableMigration } from '../helpers/deprecated-env-variable';

vi.mock('dotenv', () => ({
	default: { config: vi.fn() },
}));

describeDeprecatedEnvVariableMigration({
	title: 'Automations flag environment migration',
	canonicalName: 'AUTOMATIONS_ENABLED',
	deprecatedName: 'BETA_AUTOMATIONS_ENABLED',
	canonicalValue: 'false',
	deprecatedValue: 'false',
	ignoredDeprecatedValue: 'true',
	parse: (value) => value === 'true',
});

describeDeprecatedEnvVariableMigration({
	title: 'Context recommendations flag environment migration',
	canonicalName: 'CONTEXT_RECOMMENDATIONS_ENABLED',
	deprecatedName: 'BETA_CONTEXT_RECOMMENDATIONS_ENABLED',
	canonicalValue: 'false',
	deprecatedValue: 'false',
	ignoredDeprecatedValue: 'true',
	parse: (value) => value === 'true',
});
