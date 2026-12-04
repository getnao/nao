import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { isReadableSource, isSourceWithin, parseSourceLocation } from '@nao/shared/readable-source';
import { GoogleAuth } from 'google-auth-library';

import { env } from '../env';
import * as projectQueries from '../queries/project.queries';
import type { AgentSettings } from '../types/agent-settings';
import { safeFetchBytes, type SafeFetchBytesResult } from '../utils/safe-fetch';

const GCS_READ_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_only';
const BUCKET_READ_TIMEOUT_MS = 15_000;

export const READABLE_SOURCES_SETTINGS = 'Settings › Agent › Readable sources';

export type SourceFile = Pick<SafeFetchBytesResult, 'bytes' | 'contentType'>;

interface ReadSourceOptions {
	maxBytes: number;
	accept: string;
}

let googleAuth: GoogleAuth | null = null;
let s3Client: S3Client | null = null;

export async function getReadableSources(projectId: string): Promise<string[]> {
	return readableSourcesFromSettings(await projectQueries.getAgentSettings(projectId));
}

/** Bucket entries only count inside the operator's buckets, as nao reads them with the server's own credentials. */
export function readableSourcesFromSettings(settings: AgentSettings | null): string[] {
	return (settings?.readableSources ?? []).filter(isSourceAllowedByOperator);
}

export function isSourceAllowedByOperator(entry: string): boolean {
	return entry.startsWith('https://') || isSourceWithin(entry, env.NAO_READABLE_BUCKETS);
}

/** Refuses anything outside the readable sources itself, so no caller reads with nao's credentials unchecked. */
export async function readSource(
	src: string,
	readableSources: string[],
	options: ReadSourceOptions,
): Promise<SourceFile> {
	const location = parseSourceLocation(src);
	if (
		!location ||
		!isReadableSource(src, readableSources) ||
		(location.scheme !== 'https' && !isSourceAllowedByOperator(src))
	) {
		throw new Error('nao cannot read this source in this project.');
	}
	switch (location.scheme) {
		case 'gs':
			return readGcsObject(location.host, location.path.slice(1), options.maxBytes);
		case 's3':
			return readS3Object(location.host, location.path.slice(1), options.maxBytes);
		case 'https':
			return readHttpsFile(src, readableSources, options);
	}
}

/** A redirect can lead off the readable hosts, so the URL the file finally came from is checked again. */
async function readHttpsFile(src: string, readableSources: string[], options: ReadSourceOptions): Promise<SourceFile> {
	const file = await safeFetchBytes(src, {
		maxBytes: options.maxBytes,
		headers: { accept: options.accept },
		assertAllowedUrl: (url) => {
			if (!isReadableSource(url, readableSources)) {
				throw new Error('The link redirected to a source nao cannot read.');
			}
		},
	});
	if (!isReadableSource(file.url, readableSources)) {
		throw new Error('The link redirected to a source nao cannot read.');
	}
	return file;
}

/** Application Default Credentials: a mounted service account key, workload identity or the GCE metadata server. */
async function readGcsObject(bucket: string, key: string, maxBytes: number): Promise<SourceFile> {
	googleAuth ??= new GoogleAuth({ scopes: [GCS_READ_SCOPE] });
	const token = await googleAuth.getAccessToken();
	if (!token) {
		throw new Error('nao has no Google Cloud credentials to read this bucket.');
	}
	const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(key)}?alt=media`;
	const response = await fetch(url, {
		headers: {
			authorization: `Bearer ${token}`,
			range: oversizeProbeRange(maxBytes),
			'accept-encoding': 'identity',
		},
		signal: AbortSignal.timeout(BUCKET_READ_TIMEOUT_MS),
	});
	if (!response.ok) {
		throw new Error(`Google Cloud Storage answered ${response.status}.`);
	}
	if (!response.body) {
		throw new Error('The object has no content.');
	}
	const bytes = await readCappedStream(response.body, maxBytes);
	return {
		bytes: assertWithinSizeLimit(bytes, maxBytes),
		contentType: response.headers.get('content-type') ?? undefined,
	};
}

/** The default AWS credential chain: environment keys, a shared profile, or an ECS, EKS or EC2 role. */
async function readS3Object(bucket: string, key: string, maxBytes: number): Promise<SourceFile> {
	s3Client ??= new S3Client({
		region: process.env.AWS_REGION || 'us-east-1',
		followRegionRedirects: true,
		credentials: fromNodeProviderChain(),
	});
	const response = await s3Client.send(
		new GetObjectCommand({ Bucket: bucket, Key: key, Range: oversizeProbeRange(maxBytes) }),
		{ abortSignal: AbortSignal.timeout(BUCKET_READ_TIMEOUT_MS) },
	);
	if (!response.Body) {
		throw new Error('The object has no content.');
	}
	const bytes = await readCappedStream(response.Body.transformToWebStream(), maxBytes);
	return { bytes: assertWithinSizeLimit(bytes, maxBytes), contentType: response.ContentType };
}

/** Asks for one byte past the limit, so an oversized object is detected without downloading all of it. */
function oversizeProbeRange(maxBytes: number): string {
	return `bytes=0-${maxBytes}`;
}

/** Enforce the cap even if a server ignores the Range header. */
async function readCappedStream(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Buffer> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				return Buffer.concat(chunks, total);
			}
			total += value.byteLength;
			if (total > maxBytes) {
				throw new Error(`Files are limited to ${maxBytes / 1024 / 1024} MB.`);
			}
			chunks.push(value);
		}
	} catch (error) {
		await reader.cancel().catch(() => {});
		throw error;
	} finally {
		reader.releaseLock();
	}
}

function assertWithinSizeLimit(bytes: Buffer, maxBytes: number): Buffer {
	if (bytes.byteLength > maxBytes) {
		throw new Error(`Files are limited to ${maxBytes / 1024 / 1024} MB.`);
	}
	return bytes;
}
