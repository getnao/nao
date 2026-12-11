import type { generateOnboardingRules } from '@nao/shared/tools';
import { waitForWarehouseSetup } from '@nao/shared/tools';
import type { LlmSelectedModel } from '@nao/shared/types';
import { z } from 'zod/v4';

import { warehouseCredentialsSchema, type WarehouseProvider } from '../warehouse';

export const warehouseValidationResultSchema = z.object({
	valid: z.literal(true),
	schemas: z.array(
		z.object({
			schema: z.string(),
			tables: z.array(z.string()),
		}),
	),
});

export const warehouseTableSelectionSchema = z.discriminatedUnion('mode', [
	z.object({ mode: z.literal('all') }),
	z
		.object({
			mode: z.literal('selected'),
			schemas: z.array(z.string().min(1)).optional(),
			tables: z.array(
				z.object({
					schema: z.string().min(1),
					table: z.string().min(1),
				}),
			),
		})
		.refine(({ schemas, tables }) => tables.length > 0 || Boolean(schemas?.length), {
			message: 'Select at least one schema or table',
		}),
]);

export const notionContextSourceSchema = z.object({
	apiKey: z.string().trim().min(1),
	pages: z.array(z.string().min(1)).min(1),
});

export const confluenceContextSourceSchema = z.object({
	baseUrl: z.url().transform((value, context) => {
		const url = toConfluenceCloudUrl(value);
		if (!url) {
			context.addIssue({
				code: 'custom',
				message: 'Enter a Confluence Cloud URL such as https://acme.atlassian.net/wiki',
			});
			return z.NEVER;
		}
		return url;
	}),
	email: z.email(),
	apiToken: z.string().min(1),
	pages: z.array(z.string().min(1)).min(1),
});

export const githubFineGrainedAccessTokenSchema = z
	.string()
	.trim()
	.regex(/^github_pat_/, 'Enter a fine-grained GitHub access token');

export const githubRepositoryContextSourceSchema = z.object({
	repoFullName: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
	branch: z.string().min(1),
	accessToken: githubFineGrainedAccessTokenSchema,
});

export const githubContextValidationResultSchema = z.object({
	valid: z.literal(true),
});

export const onboardingContextSourcesSchema = z.object({
	notion: notionContextSourceSchema.optional(),
	confluence: confluenceContextSourceSchema.optional(),
	github: githubRepositoryContextSourceSchema.optional(),
});

export const notionContextValidationResultSchema = z.object({
	valid: z.literal(true),
	pages: z.array(
		z.object({
			url: z.string(),
			title: z.string(),
		}),
	),
});

export const confluenceContextValidationResultSchema = notionContextValidationResultSchema;

export const warehouseProvisioningInputSchema = warehouseCredentialsSchema.extend({
	onboardingChatId: z.uuid(),
	tableSelection: warehouseTableSelectionSchema.default({ mode: 'all' }),
});

export const warehouseBusinessContextSchema = z.object({
	additionalContext: z.string().min(1).optional(),
});

export const warehouseProvisioningWarningSchema = z.object({
	source: z.enum(['notion', 'confluence', 'github']),
	message: z.string().min(1),
});

export const warehouseContextSourcesInputSchema = z.object({
	jobId: z.uuid(),
	businessContext: warehouseBusinessContextSchema.default({}),
	contextSources: onboardingContextSourcesSchema.default({}),
});

export const WAREHOUSE_PROVISIONING_STATUSES = waitForWarehouseSetup.SETUP_STATUSES;

export type WarehouseProvisioningStatus = (typeof WAREHOUSE_PROVISIONING_STATUSES)[number];

export interface WarehouseProvisioningStep {
	status: WarehouseProvisioningStatus;
	at: string;
	attempt: number;
}

export const WAREHOUSE_CONNECTION_CHECK_OUTCOMES = ['ok', 'connection_error', 'missing_credentials'] as const;

export type WarehouseConnectionCheckOutcome = (typeof WAREHOUSE_CONNECTION_CHECK_OUTCOMES)[number];
export type WarehouseProvisioningBusinessContext = generateOnboardingRules.Input['businessContext'];
export type WarehouseProvisioningModelSelection = LlmSelectedModel;
export type WarehouseProvisioningWarning = z.infer<typeof warehouseProvisioningWarningSchema>;
export type WarehouseProvisioningInput = z.infer<typeof warehouseProvisioningInputSchema>;
export type WarehouseTableSelection = z.infer<typeof warehouseTableSelectionSchema>;
export type WarehouseValidationResult = z.infer<typeof warehouseValidationResultSchema>;
export type NotionContextSource = z.infer<typeof notionContextSourceSchema>;
export type ConfluenceContextSource = z.infer<typeof confluenceContextSourceSchema>;
export type GithubRepositoryContextSource = z.infer<typeof githubRepositoryContextSourceSchema>;
export type OnboardingContextSources = z.infer<typeof onboardingContextSourcesSchema>;
export type WarehouseSetup = waitForWarehouseSetup.Setup;
export type WarehouseSetupOutcome = waitForWarehouseSetup.Outcome;

export interface FailedWarehouseConnectionTest {
	provider: WarehouseProvider;
	error: string | null;
}

export interface OnboardingWarehouseState {
	setup: WarehouseSetup | null;
	failedConnectionTest: FailedWarehouseConnectionTest | null;
}

/**
 * The Python client parses the site URL again and reads the host differently when the URL is unusual: it takes
 * `https://acme.atlassian.net\@10.0.0.5` to an internal address. Only the URL as it is parsed here leaves this
 * function, and anything that could name another host is refused.
 */
function toConfluenceCloudUrl(value: string): string | null {
	const url = new URL(value);
	const isConfluenceCloudSite = url.protocol === 'https:' && url.hostname.endsWith('.atlassian.net');
	const namesAnotherHost = value.includes('\\') || Boolean(url.username || url.password || url.port);
	if (!isConfluenceCloudSite || namesAnotherHost || url.search || url.hash) {
		return null;
	}
	return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
