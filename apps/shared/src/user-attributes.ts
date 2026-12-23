export const USER_ATTRIBUTE_SOURCES = ['oidc', 'microsoft', 'manual'] as const;
export type UserAttributeSource = (typeof USER_ATTRIBUTE_SOURCES)[number];

export const USER_ATTRIBUTE_KINDS = ['single', 'list'] as const;
export type UserAttributeKind = (typeof USER_ATTRIBUTE_KINDS)[number];

export const BUILT_IN_USER_ATTRIBUTES = ['email', 'email_domain', 'id'] as const;
export type BuiltInUserAttribute = (typeof BUILT_IN_USER_ATTRIBUTES)[number];

export const USER_ATTRIBUTE_NAME_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;
export const USER_ATTRIBUTE_MAX_DEFINITIONS = 50;
export const USER_ATTRIBUTE_MAX_VALUES = 100;
export const USER_ATTRIBUTE_MAX_VALUE_LENGTH = 1_000;
export const USER_ATTRIBUTE_MAX_CLAIM_LENGTH = 255;

export interface UserAttributeDefinition {
	name: string;
	kind: UserAttributeKind;
	source: UserAttributeSource;
	claim?: string;
}

export interface ProjectUserAttributes {
	version: 1;
	attributes: UserAttributeDefinition[];
}

/** Values an admin set for one project member, keyed by attribute name. */
export type UserAttributeOverrides = Record<string, { values: string[]; updatedAt: string }>;

/** Values the identity provider sent at the user's last sign-in, shared by every project and keyed by `source:claim`. */
export type SyncedUserAttributes = Record<string, { values: string[]; syncedAt: string }>;

export interface StoredUserAttributeValues {
	overrides: UserAttributeOverrides;
	synced: SyncedUserAttributes;
}

/** Every value a record rule can reference for one user, keyed by attribute name. */
export type UserAttributeValues = Readonly<Record<string, readonly string[]>>;

export type StoredProjectUserAttributes = ProjectUserAttributes | Record<string, unknown> | null;
export type StoredUserAttributeOverrides = UserAttributeOverrides | Record<string, unknown> | null;
export type StoredSyncedUserAttributes = SyncedUserAttributes | Record<string, unknown> | null;

export const EMPTY_PROJECT_USER_ATTRIBUTES: ProjectUserAttributes = { version: 1, attributes: [] };

export function isBuiltInUserAttribute(name: string): name is BuiltInUserAttribute {
	return (BUILT_IN_USER_ATTRIBUTES as readonly string[]).includes(name);
}

/** Where a synced value is stored, so changing an attribute's source or claim never reuses a value read elsewhere. */
export function userAttributeSyncKey(definition: UserAttributeDefinition): string | null {
	return definition.source === 'manual' || !definition.claim ? null : `${definition.source}:${definition.claim}`;
}

export function normalizeProjectUserAttributes(value: ProjectUserAttributes): ProjectUserAttributes {
	if (value.attributes.length > USER_ATTRIBUTE_MAX_DEFINITIONS) {
		throw new Error(`A project can define at most ${USER_ATTRIBUTE_MAX_DEFINITIONS} user attributes.`);
	}
	const attributes = value.attributes.map(normalizeDefinition);
	const names = new Set(attributes.map((attribute) => attribute.name));
	if (names.size !== attributes.length) {
		throw new Error('Each user attribute name must be unique.');
	}
	return { version: 1, attributes: attributes.sort((left, right) => left.name.localeCompare(right.name)) };
}

export function parseStoredProjectUserAttributes(value: unknown): ProjectUserAttributes {
	const parsed = parseJson(value);
	if (parsed === null || parsed === undefined) {
		return EMPTY_PROJECT_USER_ATTRIBUTES;
	}
	if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.attributes)) {
		throw new Error('Stored user attributes are malformed.');
	}
	return normalizeProjectUserAttributes({ version: 1, attributes: parsed.attributes as UserAttributeDefinition[] });
}

/** Drops malformed entries instead of failing: a bad value must never block a member's queries, only match nothing. */
export function parseStoredUserAttributeOverrides(value: unknown): UserAttributeOverrides {
	return Object.fromEntries(
		parseStampedEntries(value, 'updatedAt', (key) => USER_ATTRIBUTE_NAME_PATTERN.test(key)).map(
			([key, values, updatedAt]) => [key, { values, updatedAt }],
		),
	);
}

export function parseStoredSyncedUserAttributes(value: unknown): SyncedUserAttributes {
	return Object.fromEntries(
		parseStampedEntries(value, 'syncedAt', (key) => /^(oidc|microsoft):./.test(key)).map(
			([key, values, syncedAt]) => [key, { values, syncedAt }],
		),
	);
}

/**
 * Resolves the values record rules see for one user: an admin override wins over the synced value, a manual attribute
 * only reads overrides, and the built-ins always come from the account itself.
 */
export function resolveUserAttributeValues(
	definitions: ProjectUserAttributes,
	stored: StoredUserAttributeValues,
	user: { id: string; email: string },
): UserAttributeValues {
	const values: Record<string, readonly string[]> = {
		email: [user.email],
		email_domain: [user.email.split('@').pop() ?? ''],
		id: [user.id],
	};
	for (const definition of definitions.attributes) {
		const syncKey = userAttributeSyncKey(definition);
		const resolved =
			stored.overrides[definition.name]?.values ?? (syncKey ? stored.synced[syncKey]?.values : undefined) ?? [];
		values[definition.name] = definition.kind === 'single' ? resolved.slice(0, 1) : resolved;
	}
	return values;
}

/** Reads a claim by dotted path; `null` means the claim is absent, `[]` that it is present but empty. */
export function readUserAttributeClaim(claims: Record<string, unknown>, path: string): string[] | null {
	let current: unknown = claims;
	for (const segment of path.split('.')) {
		if (!isRecord(current) || !(segment in current)) {
			return null;
		}
		current = current[segment];
	}
	return normalizeUserAttributeValues(Array.isArray(current) ? current : [current]);
}

export function normalizeUserAttributeValues(values: readonly unknown[]): string[] {
	const normalized = values
		.filter((value) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
		.map((value) => String(value).trim())
		.filter((value) => value.length > 0 && value.length <= USER_ATTRIBUTE_MAX_VALUE_LENGTH);
	return [...new Set(normalized)].slice(0, USER_ATTRIBUTE_MAX_VALUES);
}

function normalizeDefinition(value: UserAttributeDefinition): UserAttributeDefinition {
	if (!isRecord(value)) {
		throw new Error('Invalid user attribute.');
	}
	const name = typeof value.name === 'string' ? value.name.trim() : '';
	if (!USER_ATTRIBUTE_NAME_PATTERN.test(name)) {
		throw new Error(`"${name}" is not a valid attribute name: use lowercase letters, digits and underscores.`);
	}
	if (isBuiltInUserAttribute(name)) {
		throw new Error(`"${name}" is a built-in attribute.`);
	}
	if (!(USER_ATTRIBUTE_KINDS as readonly string[]).includes(value.kind)) {
		throw new Error(`Invalid kind for attribute "${name}".`);
	}
	if (!(USER_ATTRIBUTE_SOURCES as readonly string[]).includes(value.source)) {
		throw new Error(`Invalid source for attribute "${name}".`);
	}
	if (value.source === 'manual') {
		return { name, kind: value.kind, source: 'manual' };
	}
	const claim = typeof value.claim === 'string' ? value.claim.trim() : '';
	if (!claim || claim.length > USER_ATTRIBUTE_MAX_CLAIM_LENGTH || claim.split('.').some((segment) => !segment)) {
		throw new Error(`Attribute "${name}" needs the claim or field to read.`);
	}
	return { name, kind: value.kind, source: value.source, claim };
}

function parseStampedEntries(
	value: unknown,
	stampKey: string,
	isValidKey: (key: string) => boolean,
): Array<[string, string[], string]> {
	const parsed = parseJson(value);
	if (!isRecord(parsed)) {
		return [];
	}
	return Object.entries(parsed).flatMap(([key, entry]): Array<[string, string[], string]> => {
		if (
			!isValidKey(key) ||
			!isRecord(entry) ||
			!Array.isArray(entry.values) ||
			typeof entry[stampKey] !== 'string'
		) {
			return [];
		}
		return [[key, normalizeUserAttributeValues(entry.values), entry[stampKey] as string]];
	});
}

function parseJson(value: unknown): unknown {
	if (typeof value !== 'string') {
		return value;
	}
	try {
		return JSON.parse(value);
	} catch {
		throw new Error('Stored user attributes JSON is malformed.');
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
