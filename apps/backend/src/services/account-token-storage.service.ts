import type { DBAdapter, DBAdapterInstance, DBTransactionAdapter, Where } from 'better-auth';

import * as accountQueries from '../queries/account.queries';
import { sealSecret } from '../utils/secret-vault';
import { getOidcProviderId } from './oidc-auth.service';

const TOKEN_FIELDS = ['accessToken', 'refreshToken', 'idToken'] as const;
/** nao only needs these providers during the sign-in itself. */
const SIGN_IN_ONLY_PROVIDERS = ['google', 'github', 'gitlab'];

type AccountData = Record<string, unknown>;

/**
 * Encrypts the tokens of the sign-in provider before better-auth stores them, and leaves out those nao never uses
 * again. better-auth does not need to read them back: nao does, through `account.queries`.
 */
export function protectAccountTokens(createAdapter: DBAdapterInstance): DBAdapterInstance {
	return (options) => {
		const adapter = createAdapter(options);
		return {
			...withProtectedWrites(adapter),
			transaction: (callback) => adapter.transaction((transaction) => callback(withProtectedWrites(transaction))),
		} as DBAdapter;
	};
}

/** Forgets the tokens stored before nao stopped keeping them. */
export async function forgetUnusedAccountTokens(): Promise<void> {
	await accountQueries.clearAccountTokens(getSignInOnlyProviders());
}

function withProtectedWrites<T extends DBAdapter | DBTransactionAdapter>(adapter: T): T {
	const create = async (input: { model: string; data: AccountData }) =>
		adapter.create({
			...input,
			data: hasTokens(input.model, input.data) ? await protectTokens(input.data, input.data) : input.data,
		});
	const update = async (input: { model: string; where: Where[]; update: AccountData }) => {
		if (!hasTokens(input.model, input.update)) {
			return adapter.update(input);
		}
		const account = await adapter.findOne<AccountData>({ model: input.model, where: input.where });
		return account && adapter.update({ ...input, update: await protectTokens(account, input.update) });
	};
	return { ...adapter, create, update };
}

function hasTokens(model: string, data: AccountData): boolean {
	return model === 'account' && TOKEN_FIELDS.some((field) => data[field]);
}

async function protectTokens(account: AccountData, data: AccountData): Promise<AccountData> {
	const isUnused = getSignInOnlyProviders().includes(String(account.providerId));
	const owner = { userId: String(account.userId) };
	const tokens = await Promise.all(
		TOKEN_FIELDS.filter((field) => data[field]).map(
			async (field) => [field, isUnused ? null : await sealSecret(owner, String(data[field]))] as const,
		),
	);
	return { ...data, ...Object.fromEntries(tokens) };
}

/** A company can name its own OIDC provider like one of these, and nao does use the tokens of that one. */
function getSignInOnlyProviders(): string[] {
	return SIGN_IN_ONLY_PROVIDERS.filter((providerId) => providerId !== getOidcProviderId());
}
