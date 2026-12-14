import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { testRun } from '#lib/server/db/schema.ts';
import { eq, and, type Column } from 'drizzle-orm';
import type { AnyPgTable } from 'drizzle-orm/pg-core';
import { parseJsonBody } from '#lib/server/auth-utils.ts';
import { badRequest } from '#lib/server/errors.ts';
import { isPlainRecord } from '#lib/server/object-validation.ts';

export const COMMENT_CREATE_FIELDS = new Set(['content', 'parentId']);
export const COMMENT_UPDATE_FIELDS = new Set(['content']);

/**
 * Find a project-scoped resource by ID, or throw 404.
 */
export async function findOrFail(
	table: AnyPgTable,
	idCol: Column,
	projectIdCol: Column,
	resourceId: number,
	projectId: number,
	label: string
) {
	const result = await db
		.select()
		.from(table)
		.where(and(eq(idCol, resourceId), eq(projectIdCol, projectId)))
		.limit(1);

	if (result.length === 0) {
		error(404, `${label} not found`);
	}

	return result[0];
}

/**
 * Parse JSON body from a request and validate with a Zod schema.
 * Returns parsed data or throws a validation error response.
 */
export async function parseAndValidate<T>(
	request: Request,
	schema: {
		safeParse: (
			data: unknown
		) =>
			| { success: true; data: T }
			| { success: false; error: { flatten: () => { fieldErrors: Record<string, string[]> } } };
	}
): Promise<T> {
	const body = await parseJsonBody(request);
	const parsed = schema.safeParse(body);
	if (!parsed.success) {
		throw badRequest('Invalid input');
	}
	return parsed.data;
}

/**
 * Build an update object from parsed data, including only defined fields.
 * Returns null if no fields to update.
 */
export function buildUpdates<T extends Record<string, unknown>>(
	data: Partial<T>,
	fields: (keyof T)[]
): Record<string, unknown> | null {
	const updates: Record<string, unknown> = {};
	for (const field of fields) {
		if (data[field] !== undefined) {
			updates[field as string] = data[field];
		}
	}
	return Object.keys(updates).length > 0 ? updates : null;
}

/**
 * Validate comment content: required, non-empty string, max 10000 chars.
 * Returns trimmed content or a 400 Response.
 */
export function validateCommentContent(content: unknown): string | Response {
	if (!content || typeof content !== 'string' || content.trim().length === 0) {
		return badRequest('Content is required');
	}
	if (content.trim().length > 10000) {
		return badRequest('Content is too long (max 10000 characters)');
	}
	return content.trim();
}

export function validateCommentRequestBody(
	body: unknown,
	allowedFields: Set<string>
): Record<string, unknown> | Response {
	if (!isPlainRecord(body)) {
		return badRequest('Invalid request body');
	}
	if (Object.keys(body).some((key) => !allowedFields.has(key))) {
		return badRequest('Invalid comment field');
	}
	return body;
}

/**
 * Standard delete handler: verify existence then delete.
 */
export async function deleteResource(
	table: AnyPgTable,
	idCol: Column,
	projectIdCol: Column,
	resourceId: number,
	projectId: number,
	label: string
): Promise<Response> {
	await findOrFail(table, idCol, projectIdCol, resourceId, projectId, label);
	const [deleted] = await db
		.delete(table)
		.where(and(eq(idCol, resourceId), eq(projectIdCol, projectId)))
		.returning();
	if (!deleted) {
		error(404, `${label} not found`);
	}
	return Response.json({ success: true });
}

/**
 * Verify a run belongs to the project and is not COMPLETED.
 * Returns the run or throws 404/403.
 */
export async function requireEditableRun(runId: number, projectId: number) {
	const run = await db.query.testRun.findFirst({
		where: and(eq(testRun.id, runId), eq(testRun.projectId, projectId))
	});
	if (!run) {
		error(404, 'Test run not found');
	}
	if (run.status === 'COMPLETED') {
		error(403, 'Cannot modify executions in a completed run');
	}
	return run;
}
