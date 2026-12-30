import { and, eq, isNotNull, notLike, sql } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import { MESSAGING_SECRET_FIELDS, type ProjectMessagingSettingsKey } from '../types/messaging-provider';
import type { SecretOwner } from '../types/stored-secret';

/** A column that holds secrets, and how to find whose they are. */
export interface SecretSource {
	name: string;
	table: SQLiteTable;
	column: SQLiteColumn;
	key: SQLiteColumn[];
	owner: { kind: 'project' | 'user' | 'organization'; column: SQLiteColumn };
	/** For JSON values, the only fields to encrypt. Every field is a secret when it is missing. */
	fields?: readonly string[];
	/** Encrypted with the app secret before, rather than stored in plain text. */
	wasEncrypted?: boolean;
	/** Kept as it is: encrypting a value is not an edit. */
	updatedAt: SQLiteColumn;
}

export interface SecretCell {
	source: SecretSource;
	key: unknown[];
	owner: SecretOwner;
	value: string | Record<string, unknown>;
}

const project = { kind: 'project' as const, column: s.project.id };
const user = { kind: 'user' as const, column: s.user.id };

const MESSAGING_SOURCES = (Object.keys(MESSAGING_SECRET_FIELDS) as ProjectMessagingSettingsKey[]).map(
	(key): SecretSource => ({
		name: `project.${key}`,
		table: s.project,
		column: s.project[key],
		key: [s.project.id],
		owner: project,
		fields: MESSAGING_SECRET_FIELDS[key],
		updatedAt: s.project.updatedAt,
	}),
);

/** Add a column here when it starts holding a secret, so that existing values get encrypted too. */
export const SECRET_SOURCES: SecretSource[] = [
	{
		name: 'project.envVars',
		table: s.project,
		column: s.project.envVars,
		key: [s.project.id],
		owner: project,
		updatedAt: s.project.updatedAt,
	},
	...MESSAGING_SOURCES,
	...[s.projectLlmConfig.apiKey, s.projectLlmConfig.credentials].map(
		(column): SecretSource => ({
			name: `projectLlmConfig.${column.name}`,
			table: s.projectLlmConfig,
			column,
			key: [s.projectLlmConfig.id],
			owner: { kind: 'project', column: s.projectLlmConfig.projectId },
			updatedAt: s.projectLlmConfig.updatedAt,
		}),
	),
	...[s.projectDecisionConfig.apiKey, s.projectDecisionConfig.credentials].map(
		(column): SecretSource => ({
			name: `projectDecisionConfig.${column.name}`,
			table: s.projectDecisionConfig,
			column,
			key: [s.projectDecisionConfig.id],
			owner: { kind: 'project', column: s.projectDecisionConfig.projectId },
			wasEncrypted: column === s.projectDecisionConfig.apiKey,
			updatedAt: s.projectDecisionConfig.updatedAt,
		}),
	),
	...[s.user.githubAccessToken, s.user.gitlabAccessToken].map(
		(column): SecretSource => ({
			name: `user.${column.name}`,
			table: s.user,
			column,
			key: [s.user.id],
			owner: user,
			updatedAt: s.user.updatedAt,
		}),
	),
	...[s.account.accessToken, s.account.refreshToken, s.account.idToken].map(
		(column): SecretSource => ({
			name: `account.${column.name}`,
			table: s.account,
			column,
			key: [s.account.id],
			owner: { kind: 'user', column: s.account.userId },
			updatedAt: s.account.updatedAt,
		}),
	),
	{
		name: 'organization.googleClientSecret',
		table: s.organization,
		column: s.organization.googleClientSecret,
		key: [s.organization.id],
		owner: { kind: 'organization', column: s.organization.id },
		updatedAt: s.organization.updatedAt,
	},
	{
		name: 'projectWarehouseCredentials',
		table: s.projectWarehouseCredentials,
		column: s.projectWarehouseCredentials.encryptedCredentials,
		key: [s.projectWarehouseCredentials.projectId, s.projectWarehouseCredentials.connectionName],
		owner: { kind: 'project', column: s.projectWarehouseCredentials.projectId },
		wasEncrypted: true,
		updatedAt: s.projectWarehouseCredentials.updatedAt,
	},
	{
		name: 'warehouseProvisioningJob',
		table: s.warehouseProvisioningJob,
		column: s.warehouseProvisioningJob.encryptedCredentials,
		key: [s.warehouseProvisioningJob.id],
		owner: { kind: 'user', column: s.warehouseProvisioningJob.userId },
		wasEncrypted: true,
		updatedAt: s.warehouseProvisioningJob.updatedAt,
	},
	{
		name: 'contextRecommendationConfig.githubAccessToken',
		table: s.contextRecommendationConfig,
		column: s.contextRecommendationConfig.encryptedGithubAccessToken,
		key: [s.contextRecommendationConfig.projectId],
		owner: { kind: 'project', column: s.contextRecommendationConfig.projectId },
		wasEncrypted: true,
		updatedAt: s.contextRecommendationConfig.updatedAt,
	},
	{
		name: 'sandboxSecret',
		table: s.sandboxSecret,
		column: s.sandboxSecret.encryptedValue,
		key: [s.sandboxSecret.id],
		owner: { kind: 'user', column: s.sandboxSecret.userId },
		wasEncrypted: true,
		updatedAt: s.sandboxSecret.updatedAt,
	},
	...[s.mcpOAuthClient.clientSecret, s.mcpOAuthClient.clientData].map(
		(column): SecretSource => ({
			name: `mcpOAuthClient.${column.name}`,
			table: s.mcpOAuthClient,
			column,
			key: [s.mcpOAuthClient.projectId, s.mcpOAuthClient.serverName],
			owner: { kind: 'project', column: s.mcpOAuthClient.projectId },
			wasEncrypted: true,
			updatedAt: s.mcpOAuthClient.updatedAt,
		}),
	),
	// The refresh token is left out: a renewal compares it to find its row, and saves the new one encrypted.
	...[s.mcpUserToken.accessToken, s.mcpUserToken.codeVerifier].map(
		(column): SecretSource => ({
			name: `mcpUserToken.${column.name}`,
			table: s.mcpUserToken,
			column,
			key: [s.mcpUserToken.userId, s.mcpUserToken.projectId, s.mcpUserToken.serverName],
			owner: { kind: 'user', column: s.mcpUserToken.userId },
			wasEncrypted: true,
			updatedAt: s.mcpUserToken.updatedAt,
		}),
	),
];

/** What may still need encrypting. JSON values always come back, for their fields to be checked one by one. */
export const listSecretCells = async (source: SecretSource, upToDatePrefix: string): Promise<SecretCell[]> => {
	const rows = await db
		.select({
			value: source.column,
			owner: source.owner.column,
			...Object.fromEntries(source.key.map((column, index) => [`key${index}`, column])),
		})
		.from(source.table)
		.where(
			and(
				isNotNull(source.column),
				source.column.dataType === 'json' ? undefined : notLike(source.column, `${upToDatePrefix}%`),
			),
		)
		.execute();
	return (rows as Record<string, unknown>[]).map((row) => ({
		source,
		key: source.key.map((_, index) => row[`key${index}`]),
		owner: toOwner(source.owner.kind, row.owner as string),
		value: row.value as SecretCell['value'],
	}));
};

/** Returns false when the value changed since it was read, which leaves the newer one in place. */
export const replaceSecretCell = async (cell: SecretCell, value: unknown): Promise<boolean> => {
	const { source, key } = cell;
	const replaced = await db
		.update(source.table)
		.set({
			[propertyOf(source.table, source.column)]: value,
			[propertyOf(source.table, source.updatedAt)]: sql`${source.updatedAt}`,
		})
		.where(and(...source.key.map((column, index) => eq(column, key[index])), eq(source.column, cell.value)))
		.returning({ key: source.key[0] })
		.execute();
	return replaced.length > 0;
};

function toOwner(kind: SecretSource['owner']['kind'], id: string): SecretOwner {
	if (kind === 'project') {
		return { projectId: id };
	}
	return kind === 'user' ? { userId: id } : { orgId: id };
}

function propertyOf(table: SQLiteTable, column: SQLiteColumn): string {
	const property = Object.entries(table).find(([, candidate]) => candidate === column)?.[0];
	if (!property) {
		throw new Error(`Unknown column ${column.name}`);
	}
	return property;
}
