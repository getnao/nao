import crypto from 'node:crypto';

import { vi } from 'vitest';

export const FAKE_KMS_KEY_RING = 'projects/acme/locations/europe-west1/keyRings/nao';

/**
 * Stands in for Cloud KMS behind `fetch`: a key has to be created before it encrypts, and a ciphertext only opens
 * with the key and the authenticated data it was made with. The test file still mocks `google-auth-library`.
 */
export function createFakeKms() {
	const keys = new Map<string, Map<string, { plaintext: string; context: string }>>();

	const fetch = vi.fn(async (url: string, init: RequestInit): Promise<Response> => {
		const { pathname, searchParams } = new URL(url);
		const body = JSON.parse(String(init.body)) as Record<string, string>;
		const newKeyId = searchParams.get('cryptoKeyId');
		if (newKeyId) {
			if (keys.has(newKeyId)) {
				return new Response(null, { status: 409 });
			}
			keys.set(newKeyId, new Map());
			return Response.json({});
		}
		const [keyId, operation] = pathname.split('/cryptoKeys/')[1].split(':');
		const key = keys.get(keyId);
		if (!key) {
			return new Response(null, { status: 404 });
		}
		if (operation === 'encrypt') {
			if (Buffer.from(body.plaintext, 'base64').length > 64 * 1024) {
				return new Response(null, { status: 400 });
			}
			const ciphertext = crypto.randomBytes(24).toString('base64');
			key.set(ciphertext, { plaintext: body.plaintext, context: body.additionalAuthenticatedData });
			return Response.json({ ciphertext });
		}
		const sealed = key.get(body.ciphertext);
		return sealed?.context === body.additionalAuthenticatedData
			? Response.json({ plaintext: sealed.plaintext })
			: new Response(null, { status: 400 });
	});

	return { fetch, keys };
}
