import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { attachment } from '#lib/server/db/schema.ts';
import { eq, and } from 'drizzle-orm';
import { withAuth } from '#lib/server/api-handler.ts';
import { deleteFile, generateObjectKey, saveFile } from '#lib/server/storage.ts';
import { requireProjectAccess } from '#lib/server/auth-utils.ts';
import {
	getProjectIdForAttachmentReference,
	isAttachmentReferenceType
} from '#lib/server/attachment-access.ts';
import { assertMultipartContentLength } from '#lib/server/multipart-limits.ts';
import { parsePositiveFormId } from '#lib/server/form-utils.ts';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_FILE_NAME_LENGTH = 255;
const ALLOWED_MIME_TYPES = [
	'image/jpeg',
	'image/png',
	'image/gif',
	'image/webp',
	'image/svg+xml',
	'application/pdf',
	'text/plain',
	'text/csv',
	'text/html',
	'application/json',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	'application/zip',
	'video/mp4',
	'video/webm'
];

function parseReferenceId(value: FormDataEntryValue | string | null): number {
	const referenceId = parsePositiveFormId(value);
	if (referenceId === null) {
		error(400, 'Invalid referenceId');
	}

	return referenceId;
}

function validateFileName(name: string): string {
	const fileName = name.trim();
	if (!fileName) {
		error(400, 'File name is required');
	}
	if (fileName === '.' || fileName === '..') {
		error(400, 'File name is not allowed');
	}
	if (/[\x00-\x1F\x7F/\\]/.test(fileName)) {
		error(400, 'File name contains invalid characters');
	}
	if (fileName.length > MAX_FILE_NAME_LENGTH) {
		error(400, `File name must be ${MAX_FILE_NAME_LENGTH} characters or less`);
	}

	return fileName;
}

async function cleanupSavedFile(objectKey: string) {
	try {
		await deleteFile(objectKey);
	} catch {
		// Preserve the primary failure; cleanup can be retried from storage tooling.
	}
}

export const GET = withAuth(async ({ url, user }) => {
	const referenceType = url.searchParams.get('referenceType');
	const referenceIdValue = url.searchParams.get('referenceId');

	if (!isAttachmentReferenceType(referenceType)) {
		error(400, 'Invalid referenceType');
	}
	const referenceId = parseReferenceId(referenceIdValue);

	const projectId = await getProjectIdForAttachmentReference(referenceType, referenceId);
	await requireProjectAccess(user, projectId);

	const attachments = await db
		.select()
		.from(attachment)
		.where(
			and(eq(attachment.referenceType, referenceType), eq(attachment.referenceId, referenceId))
		)
		.orderBy(attachment.uploadedAt);

	return Response.json(attachments);
});

export const POST = withAuth(async ({ request, user }) => {
	assertMultipartContentLength(request, MAX_FILE_SIZE);

	const formData = await request.formData();
	const file = formData.get('file') as File | null;
	const referenceTypeValue = formData.get('referenceType');
	const referenceIdValue = formData.get('referenceId');

	if (!file || !(file instanceof File)) {
		error(400, 'No file provided');
	}

	if (typeof referenceTypeValue !== 'string' || !isAttachmentReferenceType(referenceTypeValue)) {
		error(400, 'Invalid referenceType');
	}
	const referenceType = referenceTypeValue;
	const referenceId = parseReferenceId(referenceIdValue);

	if (file.size > MAX_FILE_SIZE) {
		error(400, 'File size exceeds 10MB limit');
	}

	if (!ALLOWED_MIME_TYPES.includes(file.type)) {
		error(400, 'File type not allowed');
	}
	const fileName = validateFileName(file.name);

	const projectId = await getProjectIdForAttachmentReference(referenceType, referenceId);
	await requireProjectAccess(user, projectId);

	const objectKey = generateObjectKey(referenceType, referenceId, fileName);
	const buffer = Buffer.from(await file.arrayBuffer());

	await saveFile(objectKey, buffer);

	let created;
	try {
		[created] = await db
			.insert(attachment)
			.values({
				referenceType,
				referenceId,
				fileName,
				contentType: file.type || null,
				objectKey,
				fileSize: file.size,
				uploadedBy: user.id
			})
			.returning();
	} catch (insertError) {
		await cleanupSavedFile(objectKey);
		throw insertError;
	}

	if (!created) {
		await cleanupSavedFile(objectKey);
		error(500, 'Failed to create attachment');
	}

	return Response.json(created, { status: 201 });
});
