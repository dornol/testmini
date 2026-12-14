import { mkdir, writeFile, readFile, unlink, stat } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

import {
	S3_BUCKET,
	S3_ENDPOINT,
	S3_ACCESS_KEY_ID,
	S3_SECRET_ACCESS_KEY,
	S3_REGION
} from '$app/env/private';

// ---------------------------------------------------------------------------
// S3 client (lazy-initialized)
// ---------------------------------------------------------------------------

let s3Client: import('@aws-sdk/client-s3').S3Client | null = null;

function getS3(): import('@aws-sdk/client-s3').S3Client {
	if (!s3Client) {
		throw new Error('S3 client not initialized');
	}
	return s3Client;
}

function getS3Bucket(): string {
	return S3_BUCKET!;
}

export function isS3Enabled(): boolean {
	return !!(S3_BUCKET && S3_ENDPOINT);
}

// Validate S3 config at startup — fail fast if partially configured
if (isS3Enabled()) {
	const missing: string[] = [];
	if (!S3_ACCESS_KEY_ID) missing.push('S3_ACCESS_KEY_ID');
	if (!S3_SECRET_ACCESS_KEY) missing.push('S3_SECRET_ACCESS_KEY');
	if (missing.length > 0) {
		throw new Error(
			`S3 storage is enabled (S3_BUCKET and S3_ENDPOINT are set) but missing: ${missing.join(', ')}. ` +
				`Set these variables or remove S3_BUCKET/S3_ENDPOINT to use local filesystem.`
		);
	}
}

async function initS3(): Promise<void> {
	if (s3Client) return;
	const { S3Client } = await import('@aws-sdk/client-s3');
	s3Client = new S3Client({
		endpoint: S3_ENDPOINT,
		region: S3_REGION || 'us-east-1',
		credentials: {
			accessKeyId: S3_ACCESS_KEY_ID || '',
			secretAccessKey: S3_SECRET_ACCESS_KEY || ''
		},
		forcePathStyle: true // Required for MinIO and most S3-compatible stores
	});
}

// ---------------------------------------------------------------------------
// Local filesystem helpers
// ---------------------------------------------------------------------------

const UPLOAD_DIR = resolve(process.cwd(), 'data', 'uploads');

function validateObjectKey(objectKey: string): void {
	if (
		!objectKey ||
		objectKey.startsWith('/') ||
		objectKey.includes('\\') ||
		objectKey.includes('//') ||
		/[\x00-\x1F\x7F]/.test(objectKey) ||
		objectKey.split('/').some((segment) => segment === '.' || segment === '..')
	) {
		throw new Error('Invalid object key');
	}
}

function safePath(objectKey: string): string {
	validateObjectKey(objectKey);

	const filePath = resolve(UPLOAD_DIR, objectKey);
	if (!filePath.startsWith(UPLOAD_DIR + '/')) {
		throw new Error('Invalid object key');
	}
	return filePath;
}

function safeKey(objectKey: string): void {
	validateObjectKey(objectKey);
}

function isNotFoundError(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	if ('code' in error && error.code === 'ENOENT') return true;
	return error instanceof Error && error.message.includes('ENOENT');
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function sanitizeFileName(name: string): string {
	return name.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function generateObjectKey(
	referenceType: string,
	referenceId: number,
	fileName: string
): string {
	const uuid = randomUUID();
	const safe = sanitizeFileName(fileName);
	return `${referenceType.toLowerCase()}/${referenceId}/${uuid}_${safe}`;
}

export async function saveFile(objectKey: string, data: Buffer): Promise<void> {
	if (isS3Enabled()) {
		safeKey(objectKey);
		await initS3();
		const { PutObjectCommand } = await import('@aws-sdk/client-s3');
		await getS3().send(
			new PutObjectCommand({
				Bucket: getS3Bucket(),
				Key: objectKey,
				Body: data
			})
		);
		return;
	}

	const filePath = safePath(objectKey);
	await mkdir(dirname(filePath), { recursive: true });
	await writeFile(filePath, data);
}

export async function getFile(objectKey: string): Promise<Buffer> {
	if (isS3Enabled()) {
		safeKey(objectKey);
		await initS3();
		const { GetObjectCommand } = await import('@aws-sdk/client-s3');
		const res = await getS3().send(
			new GetObjectCommand({
				Bucket: getS3Bucket(),
				Key: objectKey
			})
		);
		return Buffer.from(await res.Body!.transformToByteArray());
	}

	return readFile(safePath(objectKey));
}

export async function deleteFile(objectKey: string): Promise<void> {
	if (isS3Enabled()) {
		safeKey(objectKey);
		await initS3();
		const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
		await getS3().send(
			new DeleteObjectCommand({
				Bucket: getS3Bucket(),
				Key: objectKey
			})
		);
		return;
	}

	const filePath = safePath(objectKey);
	try {
		await unlink(filePath);
	} catch (err) {
		if (isNotFoundError(err)) return;
		throw err;
	}
}

export async function fileExists(objectKey: string): Promise<boolean> {
	if (isS3Enabled()) {
		safeKey(objectKey);
		await initS3();
		const { HeadObjectCommand } = await import('@aws-sdk/client-s3');
		try {
			await getS3().send(
				new HeadObjectCommand({
					Bucket: getS3Bucket(),
					Key: objectKey
				})
			);
			return true;
		} catch {
			return false;
		}
	}

	try {
		await stat(safePath(objectKey));
		return true;
	} catch {
		return false;
	}
}
