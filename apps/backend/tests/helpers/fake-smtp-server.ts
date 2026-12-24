import { EventEmitter } from 'node:events';
import net from 'node:net';

export interface ReceivedEmail {
	to: string[];
	subject: string;
	html: string;
	links: string[];
}

export interface FakeSmtpServer {
	port: number;
	/** Resolves with the next email sent to `to` whose subject contains `subject`; call it before the action that sends it. */
	nextEmail(to: string, subject: string): Promise<ReceivedEmail>;
	close(): Promise<void>;
}

const EMAIL_TIMEOUT_MS = 15_000;

/** An SMTP server that accepts any login and hands each email it receives to the tests waiting for it. */
export async function startFakeSmtpServer(): Promise<FakeSmtpServer> {
	const received = new EventEmitter<{ email: [ReceivedEmail] }>();
	const server = net.createServer((socket) => serveSession(socket, (email) => received.emit('email', email)));

	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as net.AddressInfo;

	return {
		port,
		nextEmail: (to, subject) => {
			const email = waitForEmail(received, to, subject);
			email.catch(() => undefined);
			return email;
		},
		close: () => new Promise((resolve) => server.close(() => resolve())),
	};
}

export function findLink(email: ReceivedEmail, fragment: string): string {
	const link = email.links.find((candidate) => candidate.includes(fragment));
	if (!link) {
		throw new Error(`No link containing ${fragment} in ${JSON.stringify(email.links)}`);
	}
	return link;
}

function waitForEmail(
	received: EventEmitter<{ email: [ReceivedEmail] }>,
	to: string,
	subject: string,
): Promise<ReceivedEmail> {
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => {
			received.off('email', onEmail);
			reject(new Error(`No email to ${to} with "${subject}" in its subject after ${EMAIL_TIMEOUT_MS} ms`));
		}, EMAIL_TIMEOUT_MS);
		const onEmail = (email: ReceivedEmail) => {
			if (email.to.includes(to) && email.subject.includes(subject)) {
				clearTimeout(timeout);
				received.off('email', onEmail);
				resolve(email);
			}
		};
		received.on('email', onEmail);
	});
}

function serveSession(socket: net.Socket, onEmail: (email: ReceivedEmail) => void): void {
	let buffer = '';
	let recipients: string[] = [];
	let dataLines: string[] | undefined;
	let awaitingCredentials = false;
	const reply = (line: string) => socket.write(`${line}\r\n`);

	const handleLine = (line: string) => {
		if (dataLines) {
			if (line === '.') {
				onEmail(parseEmail(dataLines.join('\r\n'), recipients));
				dataLines = undefined;
				recipients = [];
				return reply('250 Queued');
			}
			dataLines.push(line.startsWith('..') ? line.slice(1) : line);
			return;
		}
		if (awaitingCredentials) {
			awaitingCredentials = false;
			return reply('235 Authenticated');
		}
		const command = line.slice(0, 4).toUpperCase();
		if (command === 'EHLO') {
			return reply('250-fake-smtp\r\n250 AUTH PLAIN');
		}
		if (command === 'AUTH') {
			awaitingCredentials = line.trim().split(' ').length === 2;
			return reply(awaitingCredentials ? '334 ' : '235 Authenticated');
		}
		if (command === 'RCPT') {
			recipients.push(line.match(/<([^>]+)>/)?.[1] ?? '');
			return reply('250 OK');
		}
		if (command === 'DATA') {
			dataLines = [];
			return reply('354 End data with <CR><LF>.<CR><LF>');
		}
		if (command === 'QUIT') {
			reply('221 Bye');
			return socket.end();
		}
		reply('250 OK');
	};

	reply('220 fake-smtp ESMTP');
	socket.on('data', (chunk: Buffer) => {
		buffer += chunk.toString('utf8');
		let end = buffer.indexOf('\r\n');
		while (end !== -1) {
			handleLine(buffer.slice(0, end));
			buffer = buffer.slice(end + 2);
			end = buffer.indexOf('\r\n');
		}
	});
	socket.on('error', () => socket.destroy());
}

function parseEmail(raw: string, to: string[]): ReceivedEmail {
	const message = parseEntity(raw);
	const html = findHtml(message) ?? '';
	const links = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1].replaceAll('&amp;', '&'));
	return { to, subject: decodeHeader(message.headers.get('subject') ?? ''), html, links };
}

/** A mailer encodes a header with quotes or non-ASCII characters into RFC 2047 words, split over several lines. */
function decodeHeader(value: string): string {
	return value
		.replaceAll(/\?=\s+=\?/g, '?==?')
		.replaceAll(/=\?[^?]+\?([QB])\?([^?]*)\?=/gi, (_, encoding: string, text: string) =>
			encoding.toUpperCase() === 'B'
				? Buffer.from(text, 'base64').toString('utf8')
				: decodeBody(text.replaceAll('_', ' '), 'quoted-printable'),
		);
}

interface MimeEntity {
	headers: Map<string, string>;
	body: string;
}

function parseEntity(raw: string): MimeEntity {
	const separator = raw.indexOf('\r\n\r\n');
	const headerBlock = separator === -1 ? raw : raw.slice(0, separator);
	const headers = new Map(
		headerBlock
			.replaceAll(/\r\n[ \t]+/g, ' ')
			.split('\r\n')
			.map((line) => {
				const colon = line.indexOf(':');
				return [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()] as const;
			}),
	);
	return { headers, body: separator === -1 ? '' : raw.slice(separator + 4) };
}

function findHtml(entity: MimeEntity): string | undefined {
	const contentType = entity.headers.get('content-type') ?? 'text/plain';
	const boundary = contentType.match(/boundary="?([^";]+)"?/)?.[1];
	if (contentType.startsWith('multipart/') && boundary) {
		return entity.body
			.split(`--${boundary}`)
			.slice(1, -1)
			.map((part) => findHtml(parseEntity(part.replace(/^\r\n/, ''))))
			.find((html) => html !== undefined);
	}
	if (!contentType.startsWith('text/html')) {
		return undefined;
	}
	return decodeBody(entity.body, entity.headers.get('content-transfer-encoding'));
}

function decodeBody(body: string, encoding: string | undefined): string {
	if (encoding === 'base64') {
		return Buffer.from(body.replaceAll(/\s/g, ''), 'base64').toString('utf8');
	}
	if (encoding === 'quoted-printable') {
		const bytes = body
			.replaceAll(/=\r\n/g, '')
			.replaceAll(/=([0-9A-F]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
		return Buffer.from(bytes, 'latin1').toString('utf8');
	}
	return body;
}
