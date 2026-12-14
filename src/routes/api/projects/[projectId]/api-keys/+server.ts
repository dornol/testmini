import { error } from '@sveltejs/kit';
import { badRequest } from '#lib/server/errors.ts';
import { db } from '#lib/server/db/index.ts';
import { projectApiKey } from '#lib/server/db/schema.ts';
import { eq, desc } from 'drizzle-orm';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { generateApiKey, hashApiKey } from '#lib/server/api-key-auth.ts';
import { parseJsonBody } from '#lib/server/auth-utils.ts';
import { isPlainRecord } from '#lib/server/object-validation.ts';

const MAX_API_KEY_NAME_LENGTH = 100;
const CONTROL_CHAR_PATTERN = /[\x00-\x1F\x7F]/;
const API_KEY_CREATE_FIELDS = new Set(['name']);

function validateRequestBody(body: unknown): Record<string, unknown> | Response {
	if (!isPlainRecord(body)) {
		return badRequest('Invalid request body');
	}
	if (Object.keys(body).some((key) => !API_KEY_CREATE_FIELDS.has(key))) {
		return badRequest('Invalid API key field');
	}
	return body;
}

function validateKeyName(value: unknown): string | Response {
	if (typeof value !== 'string') {
		return badRequest('Name is required');
	}
	const name = value.trim();
	if (!name) {
		return badRequest('Name is required');
	}
	if (CONTROL_CHAR_PATTERN.test(name)) {
		return badRequest('Name must not contain control characters');
	}
	if (name.length > MAX_API_KEY_NAME_LENGTH) {
		return badRequest(`Name must be ${MAX_API_KEY_NAME_LENGTH} characters or less`);
	}
	return name;
}

export const GET = withProjectRole(['PROJECT_ADMIN'], async ({ projectId }) => {
	const keys = await db
		.select({
			id: projectApiKey.id,
			name: projectApiKey.name,
			prefix: projectApiKey.prefix,
			lastUsedAt: projectApiKey.lastUsedAt,
			createdBy: projectApiKey.createdBy,
			createdAt: projectApiKey.createdAt
		})
		.from(projectApiKey)
		.where(eq(projectApiKey.projectId, projectId))
		.orderBy(desc(projectApiKey.createdAt));

	return Response.json(keys);
});

export const POST = withProjectRole(['PROJECT_ADMIN'], async ({ request, user, projectId }) => {
	const bodyOrError = validateRequestBody(await parseJsonBody(request));
	if (bodyOrError instanceof Response) return bodyOrError;

	const nameOrError = validateKeyName(bodyOrError.name);
	if (nameOrError instanceof Response) return nameOrError;
	const name = nameOrError;

	const rawKey = generateApiKey();
	const keyHash = hashApiKey(rawKey);
	// First 12 chars (tmk_ + 8 hex) used as display prefix
	const prefix = rawKey.slice(0, 12);

	const [created] = await db
		.insert(projectApiKey)
		.values({
			projectId,
			name,
			keyHash,
			prefix,
			createdBy: user.id
		})
		.returning();

	if (!created) error(500, 'Failed to create API key');

	// Return the full key ONCE — it cannot be retrieved again
	return Response.json(
		{
			id: created.id,
			name: created.name,
			prefix: created.prefix,
			key: rawKey,
			createdAt: created.createdAt
		},
		{ status: 201 }
	);
});
