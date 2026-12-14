import { json } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { moduleTestCase, module, testCase } from '#lib/server/db/schema.ts';
import { eq, and, inArray, sql } from 'drizzle-orm';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { parseJsonBody } from '#lib/server/auth-utils.ts';
import { badRequest, notFound } from '#lib/server/errors.ts';
import {
	validatePositiveInteger,
	validatePositiveIntegerList,
	validateRequestBody
} from '#lib/server/id-list-validation.ts';

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ request, params, projectId }) => {
		const moduleId = validatePositiveInteger(params.moduleId, 'module ID');
		if (moduleId instanceof Response) return moduleId;

		// Verify module belongs to project
		const mod = await db.query.module.findFirst({
			where: and(eq(module.id, moduleId), eq(module.projectId, projectId))
		});
		if (!mod) return notFound('Module not found');

		const bodyOrError = validateRequestBody(await parseJsonBody(request));
		if (bodyOrError instanceof Response) return bodyOrError;

		const testCaseIds = validatePositiveIntegerList(bodyOrError.testCaseIds, 'testCaseIds');
		if (testCaseIds instanceof Response) return testCaseIds;

		const validCases = await db
			.select({ id: testCase.id })
			.from(testCase)
			.where(and(eq(testCase.projectId, projectId), inArray(testCase.id, testCaseIds)));
		if (validCases.length !== testCaseIds.length) {
			return badRequest('Some test cases do not belong to this project');
		}

		const values = testCaseIds.map((tcId) => ({ moduleId, testCaseId: tcId }));
		const inserted = await db
			.insert(moduleTestCase)
			.values(values)
			.onConflictDoNothing()
			.returning({ id: moduleTestCase.id });

		return json({ added: inserted.length });
	}
);

export const DELETE = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ request, params, projectId }) => {
		const moduleId = validatePositiveInteger(params.moduleId, 'module ID');
		if (moduleId instanceof Response) return moduleId;

		const mod = await db.query.module.findFirst({
			where: and(eq(module.id, moduleId), eq(module.projectId, projectId))
		});
		if (!mod) return notFound('Module not found');

		const bodyOrError = validateRequestBody(await parseJsonBody(request));
		if (bodyOrError instanceof Response) return bodyOrError;

		const testCaseIds = validatePositiveIntegerList(bodyOrError.testCaseIds, 'testCaseIds');
		if (testCaseIds instanceof Response) return testCaseIds;

		const validCases = await db
			.select({ id: testCase.id })
			.from(testCase)
			.where(and(eq(testCase.projectId, projectId), inArray(testCase.id, testCaseIds)));
		if (validCases.length !== testCaseIds.length) {
			return badRequest('Some test cases do not belong to this project');
		}

		const deleted = await db
			.delete(moduleTestCase)
			.where(
				and(
					eq(moduleTestCase.moduleId, moduleId),
					inArray(moduleTestCase.testCaseId, testCaseIds),
					sql`exists (select 1 from module where id = ${moduleId} and project_id = ${projectId})`
				)
			)
			.returning({ id: moduleTestCase.id });

		return json({ removed: deleted.length });
	}
);
