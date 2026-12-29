import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';

import { describe, expect, it } from 'vitest';

import { nodemailerTls, postgresSsl, TLS_GROUP_LIST, tlsGroupsForHost } from '../../src/utils/tls-groups';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const HYBRID_GROUP = 'X25519MLKEM768';
const P384_GROUP = 'P-384';
const HYBRID_GROUP_ID = 0x11ec;
const P384_GROUP_ID = 0x0018;
const X25519_GROUP_ID = 0x001d;
const SERVER_GROUPS = 'X25519MLKEM768:X25519:P-256:P-384';
const ACCEPTED_GROUPS = new Set([HYBRID_GROUP, P384_GROUP]);
const GROUP_NAMES: Record<number, string> = {
	[HYBRID_GROUP_ID]: HYBRID_GROUP,
	[X25519_GROUP_ID]: 'X25519',
	[0x0017]: 'P-256',
	[P384_GROUP_ID]: P384_GROUP,
	[0x0019]: 'P-521',
};

const BUN_CLIENT = `import tls from 'node:tls';

const port = Number(process.env.TLS_PORT);
const ecdhCurve = process.env.TLS_GROUPS;
const options = {
	host: process.env.TLS_HOST || '127.0.0.1',
	port,
	servername: process.env.TLS_SERVERNAME || 'localhost',
	rejectUnauthorized: false,
	minVersion: 'TLSv1.3',
};
if (ecdhCurve) {
	options.ecdhCurve = ecdhCurve;
}
const client = tls.connect(options, () => {
	client.end();
});
client.on('error', (error) => {
	console.error(error.message);
	process.exitCode = 1;
});
`;

const BUN_POSTGRES_CLIENT = `import postgres from 'postgres';

const sql = postgres(process.env.PG_URL, {
	ssl: { rejectUnauthorized: false, ecdhCurve: process.env.TLS_GROUPS },
	max: 1,
	connect_timeout: 2,
});
try {
	await sql\`select 1\`;
	console.log('tls-ok');
} catch (error) {
	if (isTlsFailure(error)) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	} else {
		console.log('tls-ok');
	}
} finally {
	await sql.end({ timeout: 1 }).catch(() => undefined);
}

function isTlsFailure(error) {
	const message = error instanceof Error ? error.message : String(error);
	return /ssl|tls|handshake|ecdh|alert/i.test(message);
}
`;

const BUN_NODEMAILER_CLIENT = `import nodemailer from 'nodemailer';

const transporter = nodemailer.createTransport({
	host: '127.0.0.1',
	port: Number(process.env.TLS_PORT),
	secure: true,
	tls: {
		rejectUnauthorized: false,
		servername: 'localhost',
		ecdhCurve: process.env.TLS_GROUPS,
	},
});
try {
	await transporter.verify();
	console.log('tls-ok');
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	if (/ssl|tls|handshake|ecdh|alert/i.test(message)) {
		console.error(message);
		process.exitCode = 1;
	} else {
		console.log('tls-ok');
	}
} finally {
	transporter.close();
}
`;

const BUN_FETCH_CLIENT = `import { installOutboundFetchTlsGroups } from './tls-groups.ts';

installOutboundFetchTlsGroups();
try {
	const response = await fetch(process.env.FETCH_URL, { tls: { rejectUnauthorized: false } });
	await response.arrayBuffer();
	console.log('tls-ok');
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
`;

const BUN_FETCH_REDIRECT_CLIENT = `import { installOutboundFetchTlsGroups } from './tls-groups.ts';

installOutboundFetchTlsGroups();
try {
	const response = await fetch(process.env.FETCH_URL, { tls: { rejectUnauthorized: false } });
	await response.arrayBuffer();
	if (!response.ok) {
		throw new Error('redirect fetch failed with status ' + response.status);
	}
	console.log('tls-ok');
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
`;

const BUN_FETCH_PUT_REDIRECT_CLIENT = `import { installOutboundFetchTlsGroups } from './tls-groups.ts';

installOutboundFetchTlsGroups();
try {
	const response = await fetch(new Request(process.env.FETCH_URL, { method: 'PUT', body: 'update' }), {
		tls: { rejectUnauthorized: false },
	});
	const body = await response.text();
	if (!response.ok) {
		throw new Error('PUT redirect fetch failed with status ' + response.status);
	}
	console.log(body);
	console.log('tls-ok');
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
`;

const BUN_FETCH_ABORT_STREAM_CLIENT = `import { installOutboundFetchTlsGroups } from './tls-groups.ts';

installOutboundFetchTlsGroups();
const controller = new AbortController();
const body = new ReadableStream({
	start() {},
});
const pending = fetch(process.env.FETCH_URL, {
	method: 'PUT',
	body,
	duplex: 'half',
	signal: controller.signal,
	tls: { rejectUnauthorized: false },
});
setTimeout(() => {
	controller.abort();
}, 50);
try {
	await pending;
	throw new Error('aborted upload completed');
} catch (error) {
	if (error instanceof Error && error.name === 'AbortError') {
		console.log('tls-ok');
	} else {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
`;

const BUN_STARTTLS_CLIENT = `import net from 'node:net';
import tls from 'node:tls';

const port = Number(process.env.TLS_PORT);
const host = process.env.TLS_SERVERNAME || 'localhost';
const socket = net.connect({ host: '127.0.0.1', port });
socket.setEncoding('utf8');

function readReply() {
	return new Promise((resolve, reject) => {
		let buffer = '';
		const onData = (chunk) => {
			buffer += chunk;
			const lines = buffer.split(/\\r?\\n/).filter(Boolean);
			const last = lines[lines.length - 1] ?? '';
			if (/^\\d{3} /.test(last)) {
				socket.off('data', onData);
				socket.off('error', onError);
				resolve(last);
			}
		};
		const onError = (error) => {
			reject(error);
		};
		socket.on('data', onData);
		socket.on('error', onError);
	});
}

try {
	const greeting = await readReply();
	if (!greeting.startsWith('220')) {
		throw new Error('SMTP greeting failed: ' + greeting);
	}
	socket.write('EHLO localhost\\r\\n');
	const ehlo = await readReply();
	if (!ehlo.startsWith('250')) {
		throw new Error('SMTP EHLO failed: ' + ehlo);
	}
	socket.write('STARTTLS\\r\\n');
	const starttls = await readReply();
	if (!starttls.startsWith('220')) {
		throw new Error('SMTP STARTTLS failed: ' + starttls);
	}
	socket.setEncoding(null);
	await new Promise((resolve, reject) => {
		const secure = tls.connect(
			{
				socket,
				servername: host,
				rejectUnauthorized: false,
				minVersion: 'TLSv1.3',
				ecdhCurve: process.env.TLS_GROUPS,
			},
			() => {
				console.log('tls-ok');
				secure.end();
				resolve();
			},
		);
		secure.on('error', reject);
	});
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
`;

describe('TLS key exchange', () => {
	const temporaryFolder = useTemporaryFolders();

	it('negotiates X25519MLKEM768 with the Bun client when the server offers it', async () => {
		expect(await negotiatedGroup(temporaryFolder('nao-tls-'))).toBe(HYBRID_GROUP);
	});

	it('negotiates X25519MLKEM768 when the Bun client also keeps X25519 and P-256', async () => {
		expect(await negotiatedGroup(temporaryFolder('nao-tls-'), 'X25519MLKEM768:X25519:P-256:P-384')).toBe(
			HYBRID_GROUP,
		);
	});

	it.each(['X25519:P-256:P-384', 'X25519', 'P-256'])(
		'fails if a caller passes a group list that drops the hybrid (%s)',
		async (groupList) => {
			expect(await negotiatedGroup(temporaryFolder('nao-tls-'), groupList)).not.toBe(HYBRID_GROUP);
		},
	);

	it('requires OpenSSL 3.5.0 or newer', () => {
		expect(compareVersions(process.versions.openssl, '3.5.0')).toBeGreaterThanOrEqual(0);
	});

	it('negotiates X25519MLKEM768 with a default Node TLS connection', async () => {
		expect(await negotiatedDefaultNodeGroup(temporaryFolder('nao-tls-'))).toBe(HYBRID_GROUP);
	});

	it('prefers X25519MLKEM768 and keeps P-384 as the only classical group', () => {
		expect(TLS_GROUP_LIST).toBe('X25519MLKEM768:P-384');
		expect(postgresSsl(true)).toEqual({ rejectUnauthorized: false, ecdhCurve: TLS_GROUP_LIST });
		expect(postgresSsl(false)).toBeUndefined();
		expect(nodemailerTls()).toEqual({ ecdhCurve: TLS_GROUP_LIST });
		expect(tlsGroupsForHost('licenses.getnao.io')).toBe(TLS_GROUP_LIST);
		expect(tlsGroupsForHost('api.github.com')).toBeUndefined();
	});

	it('negotiates X25519MLKEM768 with the shared group list when the server offers it', async () => {
		expect(await negotiatedGroup(temporaryFolder('nao-tls-'), TLS_GROUP_LIST)).toBe(HYBRID_GROUP);
	});

	it('negotiates P-384 with the shared group list when the server offers only P-384', async () => {
		expect(await negotiatedGroup(temporaryFolder('nao-tls-'), TLS_GROUP_LIST, P384_GROUP)).toBe(P384_GROUP);
	});

	it('fails the shared group list when the server offers only P-256', async () => {
		await expect(negotiatedGroup(temporaryFolder('nao-tls-'), TLS_GROUP_LIST, 'P-256')).rejects.toThrow();
	});
});

describe('TLS peers', () => {
	const temporaryFolder = useTemporaryFolders();

	it('negotiates X25519MLKEM768 with licenses.getnao.io using the shared group list', async () => {
		expect(
			ACCEPTED_GROUPS.has(
				await remoteNegotiatedGroup(temporaryFolder('nao-tls-'), 'licenses.getnao.io', 443, TLS_GROUP_LIST),
			),
		).toBe(true);
	});

	it('negotiates X25519MLKEM768 or P-384 with raw.githubusercontent.com using the shared group list', async () => {
		expect(
			ACCEPTED_GROUPS.has(
				await remoteNegotiatedGroup(
					temporaryFolder('nao-tls-'),
					'raw.githubusercontent.com',
					443,
					TLS_GROUP_LIST,
				),
			),
		).toBe(true);
	});

	it.each(['api.github.com', 'github.com', 'gist.github.com', 'codeload.github.com'])(
		'skips %s because it cannot negotiate X25519MLKEM768 or P-384',
		async (host) => {
			const directory = temporaryFolder('nao-tls-');
			await expect(remoteNegotiatedGroup(directory, host, 443, TLS_GROUP_LIST)).rejects.toThrow();
			expect(await remoteNegotiatedGroup(directory, host, 443)).toBe('X25519');
		},
	);

	it('negotiates X25519MLKEM768 with postgres.js using the shared group list', async () => {
		expect(await postgresNegotiatedGroup(temporaryFolder('nao-tls-'), TLS_GROUP_LIST)).toBe(HYBRID_GROUP);
	});

	it('negotiates X25519MLKEM768 with nodemailer using the shared group list', async () => {
		expect(await nodemailerNegotiatedGroup(temporaryFolder('nao-tls-'), TLS_GROUP_LIST)).toBe(HYBRID_GROUP);
	});

	it('negotiates X25519MLKEM768 with outbound fetch using the shared group list', async () => {
		expect(await fetchNegotiatedGroup(temporaryFolder('nao-tls-'))).toBe(HYBRID_GROUP);
	});

	it('follows a redirect onto github.com without keeping the shared group list', async () => {
		await fetchRedirectToGithub(temporaryFolder('nao-tls-'));
	});

	it('applies the shared group list when an HTTP request redirects onto HTTPS', async () => {
		const directory = temporaryFolder('nao-tls-');
		await fetchHttpRedirectToHttps(directory, SERVER_GROUPS);
		await expect(fetchHttpRedirectToHttps(directory, 'P-256')).rejects.toThrow();
	});

	it('keeps PUT body across two 302 redirects while applying the shared group list', async () => {
		expect(await fetchPutRedirectResult(temporaryFolder('nao-tls-'))).toEqual({ method: 'PUT', body: 'update' });
	});

	it('stops reading a stream body when the fetch is aborted', async () => {
		await fetchAbortHangingStream(temporaryFolder('nao-tls-'));
	});

	it('negotiates X25519MLKEM768 with STARTTLS SMTP using the shared group list', async () => {
		expect(await starttlsNegotiatedGroup(temporaryFolder('nao-tls-'), TLS_GROUP_LIST)).toBe(HYBRID_GROUP);
	});

	const postgresPeer = configuredPostgresPeer();
	if (postgresPeer) {
		it('negotiates X25519MLKEM768 or P-384 with the configured Postgres peer', async () => {
			expect(
				ACCEPTED_GROUPS.has(
					await remotePostgresNegotiatedGroup(
						temporaryFolder('nao-tls-'),
						postgresPeer.host,
						postgresPeer.port,
						TLS_GROUP_LIST,
					),
				),
			).toBe(true);
		});
	} else {
		it('skips the configured Postgres peer because no SSL Postgres is configured', () => {
			expect(configuredPostgresPeer()).toBeUndefined();
		});
	}

	const smtpPeer = configuredSmtpPeer();
	if (smtpPeer) {
		it('negotiates X25519MLKEM768 or P-384 with the configured SMTP peer', async () => {
			expect(
				ACCEPTED_GROUPS.has(
					await remoteSmtpNegotiatedGroup(temporaryFolder('nao-tls-'), smtpPeer, TLS_GROUP_LIST),
				),
			).toBe(true);
		});
	} else {
		it('skips the configured SMTP peer because SMTP is not configured', () => {
			expect(configuredSmtpPeer()).toBeUndefined();
		});
	}
});

async function negotiatedGroup(directory: string, groupList?: string, serverGroups = SERVER_GROUPS): Promise<string> {
	const { key, cert } = writeCertificate(directory);
	const server = tls.createServer(
		{ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: serverGroups },
		(socket) => {
			socket.end();
		},
	);
	return handshakeThroughProxy(server, (proxyPort) => connectWithBun(proxyPort, directory, groupList), groupList);
}

async function negotiatedDefaultNodeGroup(directory: string): Promise<string> {
	const { key, cert } = writeCertificate(directory);
	const server = tls.createServer({ key, cert }, (socket) => {
		socket.end();
	});
	return handshakeThroughProxy(server, (proxyPort) => connectWithNode(proxyPort));
}

async function postgresNegotiatedGroup(directory: string, groupList: string): Promise<string> {
	const { key, cert } = writeCertificate(directory);
	const server = createPostgresTlsServer(key, cert, SERVER_GROUPS);
	const port = await listen(server);
	try {
		return await handshakeThroughExistingServer(server, port, (proxyPort) =>
			connectWithBunPostgres(proxyPort, directory, groupList),
		);
	} finally {
		await closeServer(server);
	}
}

async function nodemailerNegotiatedGroup(directory: string, groupList: string): Promise<string> {
	const { key, cert } = writeCertificate(directory);
	const server = createSmtpTlsServer(key, cert, SERVER_GROUPS);
	return handshakeThroughProxy(server, (proxyPort) => connectWithBunNodemailer(proxyPort, directory, groupList));
}

async function fetchNegotiatedGroup(directory: string): Promise<string> {
	const { key, cert } = writeCertificate(directory);
	const server = tls.createServer(
		{ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: SERVER_GROUPS },
		(socket) => {
			socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n');
		},
	);
	return handshakeThroughProxy(server, (proxyPort) => connectWithBunFetch(proxyPort, directory));
}

async function fetchPutRedirectResult(directory: string): Promise<{ method: string; body: string }> {
	const { key, cert } = writeCertificate(directory);
	let seenMethod = '';
	let seenBody = '';
	const destination = tls.createServer(
		{ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: SERVER_GROUPS },
		(socket) => {
			let request = '';
			let responded = false;
			socket.on('data', (chunk) => {
				if (responded) {
					return;
				}
				request += chunk.toString('utf8');
				const separator = request.indexOf('\r\n\r\n');
				if (separator === -1) {
					return;
				}
				const headers = request.slice(0, separator);
				const contentLength = Number(/content-length:\s*(\d+)/i.exec(headers)?.[1] ?? 0);
				const body = request.slice(separator + 4);
				if (body.length < contentLength) {
					return;
				}
				responded = true;
				seenMethod = request.split(' ')[0] ?? '';
				seenBody = body.slice(0, contentLength);
				socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${seenBody.length}\r\n\r\n${seenBody}`);
			});
		},
	);
	const destinationPort = await listen(destination);
	const secondRedirector = tls.createServer(
		{ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: SERVER_GROUPS },
		(socket) => {
			socket.end(
				`HTTP/1.1 302 Found\r\nLocation: https://127.0.0.1:${destinationPort}/\r\nContent-Length: 0\r\n\r\n`,
			);
		},
	);
	const secondRedirectorPort = await listen(secondRedirector);
	const firstRedirector = tls.createServer(
		{ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: SERVER_GROUPS },
		(socket) => {
			socket.end(
				`HTTP/1.1 302 Found\r\nLocation: https://127.0.0.1:${secondRedirectorPort}/\r\nContent-Length: 0\r\n\r\n`,
			);
		},
	);
	const firstRedirectorPort = await listen(firstRedirector);
	try {
		await connectWithBunFetchPutRedirect(firstRedirectorPort, directory);
		return { method: seenMethod, body: seenBody };
	} finally {
		await closeServer(firstRedirector);
		await closeServer(secondRedirector);
		await closeServer(destination);
	}
}

async function fetchHttpRedirectToHttps(directory: string, destinationGroups: string): Promise<void> {
	const { key, cert } = writeCertificate(directory);
	const destination = tls.createServer(
		{ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: destinationGroups },
		(socket) => {
			socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n');
		},
	);
	const destinationPort = await listen(destination);
	const redirector = net.createServer((socket) => {
		socket.once('data', () => {
			socket.end(
				`HTTP/1.1 302 Found\r\nLocation: https://127.0.0.1:${destinationPort}/\r\nContent-Length: 0\r\n\r\n`,
			);
		});
	});
	const redirectorPort = await listen(redirector);
	try {
		await connectWithBunFetchHttpRedirect(redirectorPort, directory);
	} finally {
		await closeServer(redirector);
		await closeServer(destination);
	}
}

async function fetchRedirectToGithub(directory: string): Promise<void> {
	const { key, cert } = writeCertificate(directory);
	const server = tls.createServer(
		{ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: SERVER_GROUPS },
		(socket) => {
			socket.end('HTTP/1.1 302 Found\r\nLocation: https://github.com/\r\nContent-Length: 0\r\n\r\n');
		},
	);
	const port = await listen(server);
	try {
		await connectWithBunFetchRedirect(port, directory);
	} finally {
		await closeServer(server);
	}
}

async function fetchAbortHangingStream(directory: string): Promise<void> {
	const { key, cert } = writeCertificate(directory);
	const server = tls.createServer(
		{ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: SERVER_GROUPS },
		(socket) => {
			socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n');
		},
	);
	const port = await listen(server);
	try {
		await connectWithBunFetchAbortStream(port, directory);
	} finally {
		await closeServer(server);
	}
}

async function starttlsNegotiatedGroup(directory: string, groupList: string): Promise<string> {
	const { key, cert } = writeCertificate(directory);
	const server = createStarttlsSmtpServer(key, cert, SERVER_GROUPS);
	return handshakeThroughProxy(server, (proxyPort) =>
		connectWithBunStarttls(proxyPort, directory, groupList, 'localhost'),
	);
}

async function remoteNegotiatedGroup(
	directory: string,
	host: string,
	port: number,
	groupList?: string,
): Promise<string> {
	return handshakeThroughRemoteProxy(host, port, (proxyPort) =>
		connectWithBun(proxyPort, directory, groupList, host),
	);
}

async function remotePostgresNegotiatedGroup(
	directory: string,
	host: string,
	port: number,
	groupList: string,
): Promise<string> {
	return handshakeThroughRemoteProxy(host, port, (proxyPort) =>
		connectWithBunPostgres(proxyPort, directory, groupList),
	);
}

async function handshakeThroughProxy(
	server: net.Server,
	connect: (proxyPort: number) => Promise<void>,
	_groupList?: string,
): Promise<string> {
	const serverRecords: Buffer[] = [];
	let proxy: net.Server | undefined;
	try {
		const serverPort = await listen(server);
		proxy = createRecordingProxy(serverPort, '127.0.0.1', serverRecords);
		const proxyPort = await listen(proxy);
		await connect(proxyPort);
		return selectedGroup(Buffer.concat(serverRecords));
	} finally {
		if (proxy) {
			await closeServer(proxy);
		}
		await closeServer(server);
	}
}

async function handshakeThroughExistingServer(
	_server: net.Server,
	serverPort: number,
	connect: (proxyPort: number) => Promise<void>,
): Promise<string> {
	const serverRecords: Buffer[] = [];
	const proxy = createRecordingProxy(serverPort, '127.0.0.1', serverRecords);
	try {
		const proxyPort = await listen(proxy);
		await connect(proxyPort);
		return selectedGroup(Buffer.concat(serverRecords));
	} finally {
		await closeServer(proxy);
	}
}

async function handshakeThroughRemoteProxy(
	host: string,
	port: number,
	connect: (proxyPort: number) => Promise<void>,
): Promise<string> {
	const serverRecords: Buffer[] = [];
	const proxy = createRecordingProxy(port, host, serverRecords);
	try {
		const proxyPort = await listen(proxy);
		await connect(proxyPort);
		return selectedGroup(Buffer.concat(serverRecords));
	} finally {
		await closeServer(proxy);
	}
}

function createRecordingProxy(port: number, host: string, serverRecords: Buffer[]): net.Server {
	return net.createServer((socket) => {
		const upstream = net.connect({ host, port, allowHalfOpen: true });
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
}

function createPostgresTlsServer(key: Buffer, cert: Buffer, serverGroups: string): net.Server {
	return net.createServer((socket) => {
		socket.once('data', () => {
			socket.write('S');
			const secureSocket = new tls.TLSSocket(socket, {
				isServer: true,
				key,
				cert,
				minVersion: 'TLSv1.3',
				maxVersion: 'TLSv1.3',
				ecdhCurve: serverGroups,
			});
			secureSocket.on('secure', () => {
				secureSocket.resume();
			});
			secureSocket.on('error', () => {
				socket.destroy();
			});
		});
	});
}

function createSmtpTlsServer(key: Buffer, cert: Buffer, serverGroups: string): net.Server {
	return tls.createServer(
		{ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: serverGroups },
		(socket) => {
			socket.write('220 localhost ESMTP\r\n');
			socket.on('data', (chunk) => {
				const command = chunk.toString('utf8').slice(0, 4).toUpperCase();
				if (command === 'EHLO' || command === 'HELO') {
					socket.write('250 localhost\r\n');
					return;
				}
				if (command === 'QUIT') {
					socket.write('221 bye\r\n');
					socket.end();
					return;
				}
				socket.write('250 OK\r\n');
			});
		},
	);
}

function createStarttlsSmtpServer(key: Buffer, cert: Buffer, serverGroups: string): net.Server {
	return net.createServer((socket) => {
		socket.write('220 localhost ESMTP\r\n');
		socket.on('data', (chunk) => {
			const command = chunk.toString('utf8').slice(0, 8).toUpperCase();
			if (command.startsWith('EHLO') || command.startsWith('HELO')) {
				socket.write('250-localhost\r\n250 STARTTLS\r\n');
				return;
			}
			if (command.startsWith('STARTTLS')) {
				socket.removeAllListeners('data');
				socket.write('220 Ready to start TLS\r\n');
				const secureSocket = new tls.TLSSocket(socket, {
					isServer: true,
					key,
					cert,
					minVersion: 'TLSv1.3',
					maxVersion: 'TLSv1.3',
					ecdhCurve: serverGroups,
				});
				secureSocket.on('secure', () => {
					secureSocket.write('220 localhost ESMTP\r\n');
					secureSocket.end();
				});
				secureSocket.on('error', () => {
					socket.destroy();
				});
			}
		});
	});
}

function connectWithNode(port: number): Promise<void> {
	return new Promise((resolve, reject) => {
		const client = tls.connect(
			{
				host: '127.0.0.1',
				port,
				servername: 'localhost',
				rejectUnauthorized: false,
			},
			() => {
				client.end();
				resolve();
			},
		);
		client.on('error', reject);
	});
}

function compareVersions(actual: string, minimum: string): number {
	const actualParts = actual.split('.').map((part) => Number.parseInt(part, 10));
	const minimumParts = minimum.split('.').map((part) => Number.parseInt(part, 10));
	const length = Math.max(actualParts.length, minimumParts.length);
	for (let index = 0; index < length; index += 1) {
		const difference = (actualParts[index] ?? 0) - (minimumParts[index] ?? 0);
		if (difference !== 0) {
			return difference;
		}
	}
	return 0;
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

function connectWithBun(
	port: number,
	directory: string,
	groupList: string | undefined,
	servername = 'localhost',
): Promise<void> {
	const scriptPath = path.join(directory, `tls-client-${port}.mjs`);
	writeFileSync(scriptPath, BUN_CLIENT);
	return spawnBun(scriptPath, {
		TLS_PORT: String(port),
		TLS_GROUPS: groupList ?? '',
		TLS_SERVERNAME: servername,
	});
}

function connectWithBunPostgres(port: number, directory: string, groupList: string): Promise<void> {
	const scriptPath = path.join(directory, `tls-postgres-${port}.mjs`);
	writeFileSync(scriptPath, BUN_POSTGRES_CLIENT);
	return spawnBun(
		scriptPath,
		{
			PG_URL: `postgres://nao:nao@127.0.0.1:${port}/nao`,
			TLS_GROUPS: groupList,
		},
		path.resolve(import.meta.dirname, '../../..'),
		true,
	);
}

function connectWithBunNodemailer(port: number, directory: string, groupList: string): Promise<void> {
	const scriptPath = path.join(directory, 'tls-nodemailer.mjs');
	writeFileSync(scriptPath, BUN_NODEMAILER_CLIENT);
	return spawnBun(
		scriptPath,
		{
			TLS_PORT: String(port),
			TLS_GROUPS: groupList,
		},
		path.resolve(import.meta.dirname, '../../..'),
		true,
	);
}

function connectWithBunFetch(port: number, directory: string): Promise<void> {
	const scriptPath = path.join(directory, 'tls-fetch.mjs');
	writeFileSync(scriptPath, BUN_FETCH_CLIENT);
	writeTlsGroupsModule(directory);
	return spawnBun(
		scriptPath,
		{
			FETCH_URL: `https://127.0.0.1:${port}/`,
		},
		undefined,
		true,
	);
}

function connectWithBunFetchPutRedirect(port: number, directory: string): Promise<void> {
	const scriptPath = path.join(directory, 'tls-fetch-put-redirect.mjs');
	writeFileSync(scriptPath, BUN_FETCH_PUT_REDIRECT_CLIENT);
	writeTlsGroupsModule(directory);
	return spawnBun(
		scriptPath,
		{
			FETCH_URL: `https://127.0.0.1:${port}/`,
		},
		undefined,
		true,
	);
}

function connectWithBunFetchRedirect(port: number, directory: string): Promise<void> {
	const scriptPath = path.join(directory, 'tls-fetch-redirect.mjs');
	writeFileSync(scriptPath, BUN_FETCH_REDIRECT_CLIENT);
	writeTlsGroupsModule(directory);
	return spawnBun(
		scriptPath,
		{
			FETCH_URL: `https://127.0.0.1:${port}/`,
		},
		undefined,
		true,
	);
}

function connectWithBunFetchAbortStream(port: number, directory: string): Promise<void> {
	const scriptPath = path.join(directory, 'tls-fetch-abort-stream.mjs');
	writeFileSync(scriptPath, BUN_FETCH_ABORT_STREAM_CLIENT);
	writeTlsGroupsModule(directory);
	return spawnBun(
		scriptPath,
		{
			FETCH_URL: `https://127.0.0.1:${port}/`,
		},
		undefined,
		true,
	);
}

function connectWithBunFetchHttpRedirect(port: number, directory: string): Promise<void> {
	const scriptPath = path.join(directory, 'tls-fetch-http-redirect.mjs');
	writeFileSync(scriptPath, BUN_FETCH_REDIRECT_CLIENT);
	writeTlsGroupsModule(directory);
	return spawnBun(
		scriptPath,
		{
			FETCH_URL: `http://127.0.0.1:${port}/`,
		},
		undefined,
		true,
	);
}

function connectWithBunStarttls(port: number, directory: string, groupList: string, servername: string): Promise<void> {
	const scriptPath = path.join(directory, `tls-starttls-${port}.mjs`);
	writeFileSync(scriptPath, BUN_STARTTLS_CLIENT);
	return spawnBun(
		scriptPath,
		{
			TLS_PORT: String(port),
			TLS_GROUPS: groupList,
			TLS_SERVERNAME: servername,
		},
		undefined,
		true,
	);
}

function writeTlsGroupsModule(directory: string): void {
	writeFileSync(
		path.join(directory, 'tls-groups.ts'),
		readFileSync(path.resolve(import.meta.dirname, '../../src/utils/tls-groups.ts')),
	);
}

function spawnBun(scriptPath: string, env: Record<string, string>, cwd?: string, requireTlsOk = false): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn('bun', [scriptPath], {
			cwd,
			env: { ...process.env, ...env },
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		const timer = setTimeout(() => {
			child.kill();
			reject(new Error('bun tls client timed out'));
		}, 10_000);
		child.stdout.on('data', (chunk: Buffer) => {
			stdout.push(chunk);
		});
		child.stderr.on('data', (chunk: Buffer) => {
			stderr.push(chunk);
		});
		child.on('error', (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			if (code === 0 && (!requireTlsOk || Buffer.concat(stdout).toString().includes('tls-ok'))) {
				resolve();
				return;
			}
			const message = Buffer.concat(stderr).toString().trim();
			reject(new Error(message || `bun tls client exited ${code}`));
		});
	});
}

function configuredPostgresPeer(): { host: string; port: number } | undefined {
	const uri = process.env.DB_URI;
	if (!uri || process.env.DB_SSL !== 'true') {
		return undefined;
	}
	if (!uri.startsWith('postgres://') && !uri.startsWith('postgresql://')) {
		return undefined;
	}
	const url = new URL(uri);
	return { host: url.hostname, port: Number(url.port || 5432) };
}

function configuredSmtpPeer(): { host: string; port: number; implicitTls: boolean } | undefined {
	const host = process.env.SMTP_HOST;
	if (!host) {
		return undefined;
	}
	const implicitTls = process.env.SMTP_SSL === 'true';
	return { host, port: Number(process.env.SMTP_PORT || (implicitTls ? 465 : 587)), implicitTls };
}

async function remoteSmtpNegotiatedGroup(
	directory: string,
	peer: { host: string; port: number; implicitTls: boolean },
	groupList: string,
): Promise<string> {
	if (peer.implicitTls) {
		return remoteNegotiatedGroup(directory, peer.host, peer.port, groupList);
	}
	return handshakeThroughRemoteProxy(peer.host, peer.port, (proxyPort) =>
		connectWithBunStarttls(proxyPort, directory, groupList, peer.host),
	);
}

const serverSockets = new WeakMap<net.Server, Set<net.Socket>>();

function listen(server: net.Server): Promise<number> {
	const sockets = new Set<net.Socket>();
	serverSockets.set(server, sockets);
	server.on('connection', (socket) => {
		sockets.add(socket);
		socket.on('close', () => {
			sockets.delete(socket);
		});
	});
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
	for (const socket of serverSockets.get(server) ?? []) {
		socket.destroy();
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

function selectedGroup(bytes: Buffer): string {
	const group = serverHelloKeyShareGroup(tlsRecords(bytes));
	const name = GROUP_NAMES[group];
	if (!name) {
		throw new Error(`negotiated group 0x${group.toString(16)} is not a known TLS group`);
	}
	return name;
}

function tlsRecords(bytes: Buffer): Buffer {
	for (let offset = 0; offset + 1 < bytes.length; offset++) {
		if (bytes[offset] === 22 && bytes[offset + 1] === 3) {
			return bytes.subarray(offset);
		}
	}
	return bytes;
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
