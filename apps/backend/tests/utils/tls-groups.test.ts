import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';

import { describe, expect, it } from 'vitest';

import { useTemporaryFolders } from '../helpers/temporary-folders';

const HYBRID_GROUP = 'X25519MLKEM768';
const HYBRID_GROUP_ID = 0x11ec;
const SERVER_GROUPS = 'X25519MLKEM768:X25519:P-256:P-384';

describe('TLS key exchange', () => {
	const temporaryFolder = useTemporaryFolders();

	it('negotiates X25519MLKEM768 when the server offers it', async () => {
		expect(await negotiatedGroup(temporaryFolder('nao-tls-'))).toBe(HYBRID_GROUP);
	});

	it('negotiates X25519MLKEM768 when the caller also keeps X25519 and P-256', async () => {
		expect(await negotiatedGroup(temporaryFolder('nao-tls-'), 'X25519MLKEM768:X25519:P-256:P-384')).toBe(
			HYBRID_GROUP,
		);
	});

	it.each(['X25519:P-256:P-384', 'X25519', 'P-256'])(
		'fails if a caller passes a group list that drops the hybrid (%s)',
		async (groupList) => {
			await expect(negotiatedGroup(temporaryFolder('nao-tls-'), groupList)).rejects.toThrow(HYBRID_GROUP);
		},
	);
});

async function negotiatedGroup(directory: string, groupList?: string): Promise<string> {
	const ecdhCurve = clientGroupList(groupList);
	const { key, cert } = writeCertificate(directory);
	const server = tls.createServer(
		{ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: SERVER_GROUPS },
		(socket) => {
			socket.end();
		},
	);
	const serverRecords: Buffer[] = [];
	let proxy: net.Server | undefined;
	try {
		const serverPort = await listen(server);
		proxy = net.createServer((socket) => {
			const upstream = net.connect({ host: '127.0.0.1', port: serverPort, allowHalfOpen: true });
			socket.on('data', (chunk) => {
				upstream.write(chunk);
			});
			upstream.on('data', (chunk) => {
				serverRecords.push(chunk);
				socket.write(chunk);
			});
			socket.on('error', () => {
				upstream.destroy();
			});
			upstream.on('error', () => {
				socket.destroy();
			});
			socket.on('end', () => {
				upstream.end();
			});
			upstream.on('end', () => {
				socket.end();
			});
		});
		const proxyPort = await listen(proxy);
		await connectTls(proxyPort, ecdhCurve);
		return selectedGroup(Buffer.concat(serverRecords));
	} finally {
		if (proxy) {
			await closeServer(proxy);
		}
		await closeServer(server);
	}
}

function clientGroupList(groupList: string | undefined): string | undefined {
	if (groupList === undefined) {
		return undefined;
	}
	if (!groupList.split(':').includes(HYBRID_GROUP)) {
		throw new Error(`group list drops ${HYBRID_GROUP}`);
	}
	return groupList;
}

function writeCertificate(directory: string): { key: Buffer; cert: Buffer } {
	const keyPath = path.join(directory, 'key.pem');
	const certPath = path.join(directory, 'cert.pem');
	execFileSync(
		'openssl',
		[
			'req',
			'-x509',
			'-newkey',
			'ec',
			'-pkeyopt',
			'ec_paramgen_curve:prime256v1',
			'-keyout',
			keyPath,
			'-out',
			certPath,
			'-days',
			'1',
			'-nodes',
			'-subj',
			'/CN=localhost',
		],
		{ stdio: 'ignore' },
	);
	return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
}

function listen(server: net.Server): Promise<number> {
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			if (address === null || typeof address === 'string') {
				reject(new Error('TLS test server has no port'));
				return;
			}
			resolve(address.port);
		});
	});
}

function closeServer(server: net.Server): Promise<void> {
	if (!server.listening) {
		return Promise.resolve();
	}
	return new Promise((resolve, reject) => {
		server.close((error) => {
			if (error) {
				reject(error);
				return;
			}
			resolve();
		});
	});
}

function connectTls(port: number, ecdhCurve: string | undefined): Promise<void> {
	return new Promise((resolve, reject) => {
		const options: tls.ConnectionOptions = {
			host: '127.0.0.1',
			port,
			servername: 'localhost',
			rejectUnauthorized: false,
			minVersion: 'TLSv1.3',
		};
		if (ecdhCurve !== undefined) {
			options.ecdhCurve = ecdhCurve;
		}
		const client = tls.connect(options, () => {
			client.end();
		});
		client.on('error', reject);
		client.on('close', () => {
			resolve();
		});
	});
}

// Node 22 reports a hybrid group as {} from getEphemeralKeyInfo, so the name comes from the ServerHello key share.
function selectedGroup(bytes: Buffer): string {
	const group = serverHelloKeyShareGroup(bytes);
	if (group !== HYBRID_GROUP_ID) {
		throw new Error(`negotiated group 0x${group.toString(16)} is not ${HYBRID_GROUP}`);
	}
	return HYBRID_GROUP;
}

function serverHelloKeyShareGroup(bytes: Buffer): number {
	let offset = 0;
	while (offset + 5 <= bytes.length) {
		const recordType = bytes[offset];
		const length = bytes.readUInt16BE(offset + 3);
		const end = offset + 5 + length;
		if (end > bytes.length) {
			break;
		}
		const fragment = bytes.subarray(offset + 5, end);
		offset = end;
		if (recordType !== 22 || fragment.length < 4 || fragment[0] !== 2) {
			continue;
		}
		const group = keyShareGroup(fragment.subarray(4));
		if (group !== undefined) {
			return group;
		}
	}
	throw new Error('ServerHello did not select a group');
}

function keyShareGroup(body: Buffer): number | undefined {
	if (body.length < 39) {
		return undefined;
	}
	let offset = 34;
	const sessionLength = body[offset] ?? 0;
	offset += 1 + sessionLength + 3;
	if (offset + 2 > body.length) {
		return undefined;
	}
	const extensionsLength = body.readUInt16BE(offset);
	offset += 2;
	const extensionsEnd = offset + extensionsLength;
	if (extensionsEnd > body.length) {
		return undefined;
	}
	while (offset + 4 <= extensionsEnd) {
		const extensionType = body.readUInt16BE(offset);
		const extensionLength = body.readUInt16BE(offset + 2);
		const dataStart = offset + 4;
		const dataEnd = dataStart + extensionLength;
		if (dataEnd > extensionsEnd) {
			return undefined;
		}
		if (extensionType === 51 && extensionLength >= 2) {
			return body.readUInt16BE(dataStart);
		}
		offset = dataEnd;
	}
	return undefined;
}
