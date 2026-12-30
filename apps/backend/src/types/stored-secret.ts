/** Starts every value encrypted by `utils/secret-vault`, followed by what encrypted it. */
export const SEALED_PREFIX = 'nao-sealed:';
/** Encrypted in Cloud KMS, by its owner's own key. */
export const KMS_SEALED_PREFIX = `${SEALED_PREFIX}kms:v1:`;
/** Encrypted by the master key of the server, whose id comes next. */
export const LOCAL_SEALED_PREFIX = `${SEALED_PREFIX}local:v1:`;

/** Whose secret it is: a secret copied to another owner does not open. */
export type SecretOwner = { projectId: string } | { userId: string } | { orgId: string };

declare const storedSecret: unique symbol;

/**
 * A secret as the database holds it: encrypted, or still plain when no master key is configured.
 * It is a string at runtime, but not for the compiler, so it cannot be used without `openSecret`.
 */
export interface StoredSecret {
	readonly [storedSecret]: true;
}

/** `T` with the given fields holding stored secrets. */
export type WithStoredSecrets<T, K extends keyof T> = {
	[P in keyof T]: P extends K ? StoredSecret | Extract<T[P], null | undefined> : T[P];
};

/** `T` once `openSecret` has read its secrets, alone or in a record. */
export type WithOpenedSecrets<T> = {
	[P in keyof T]: OpenedValue<T[P]>;
};

type OpenedValue<V> = V extends StoredSecret
	? string
	: V extends Record<string, StoredSecret>
		? Record<string, string>
		: V;
