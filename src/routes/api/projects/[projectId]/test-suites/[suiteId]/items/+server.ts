import { error } from '@sveltejs/kit';
import { badRequest } from '#lib/server/errors.ts';
import { db } from '#lib/server/db/index.ts';
import { testSuite, testSuiteItem, testCase } from '#lib/server/db/schema.ts';
import { eq, and, inArray, sql } from 'drizzle-orm';
import { parseJsonBody, parseId } from '#lib/server/auth-utils.ts';
import { withProjectRole } from '#lib/server/api-handler.ts';
import {
	validatePositiveIntegerList,
	validateRequestBody
} from '#lib/server/id-list-validation.ts';

const SUITE_ITEMS_FIELDS = new Set(['testCaseIds']);

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA'],
	async ({ request, params, projectId }) => {
		const suiteId = parseId(params.suiteId, 'suite ID');

		const suite = await db.query.testSuite.findFirst({
			where: and(eq(testSuite.id, suiteId), eq(testSuite.projectId, projectId))
		});

		if (!suite) {
			error(404, 'Suite not found');
		}

		const bodyOrError = validateRequestBody(await parseJsonBody(request));
		if (bodyOrError instanceof Response) return bodyOrError;
		if (Object.keys(bodyOrError).some((key) => !SUITE_ITEMS_FIELDS.has(key))) {
			return badRequest('Invalid suite item field');
		}

		const testCaseIds = validatePositiveIntegerList(bodyOrError.testCaseIds, 'testCaseIds');
		if (testCaseIds instanceof Response) return testCaseIds;

		// Validate all test cases belong to the same project
		const validTestCases = await db
			.select({ id: testCase.id })
			.from(testCase)
			.where(and(inArray(testCase.id, testCaseIds), eq(testCase.projectId, projectId)));
		if (validTestCases.length !== testCaseIds.length) {
			return badRequest('Some test cases do not belong to this project');
		}

		const values = testCaseIds.map((tcId) => ({
			suiteId,
			testCaseId: tcId
		}));

		const inserted = await db
			.insert(testSuiteItem)
			.values(values)
			.onConflictDoNothing()
			.returning({ id: testSuiteItem.id });

		return Response.json({ success: true, added: inserted.length });
	}
);

export const DELETE = withProjectRole(
	['PROJECT_ADMIN', 'QA'],
	async ({ request, params, projectId }) => {
		const suiteId = parseId(params.suiteId, 'suite ID');

		const suite = await db.query.testSuite.findFirst({
			where: and(eq(testSuite.id, suiteId), eq(testSuite.projectId, projectId))
		});

		if (!suite) {
			error(404, 'Suite not found');
		}

		const bodyOrError = validateRequestBody(await parseJsonBody(request));
		if (bodyOrError instanceof Response) return bodyOrError;
		if (Object.keys(bodyOrError).some((key) => !SUITE_ITEMS_FIELDS.has(key))) {
			return badRequest('Invalid suite item field');
		}

		const testCaseIds = validatePositiveIntegerList(bodyOrError.testCaseIds, 'testCaseIds');
		if (testCaseIds instanceof Response) return testCaseIds;

		const validTestCases = await db
			.select({ id: testCase.id })
			.from(testCase)
			.where(and(inArray(testCase.id, testCaseIds), eq(testCase.projectId, projectId)));
		if (validTestCases.length !== testCaseIds.length) {
			return badRequest('Some test cases do not belong to this project');
		}

		const deleted = await db
			.delete(testSuiteItem)
			.where(
				and(
					eq(testSuiteItem.suiteId, suiteId),
					inArray(testSuiteItem.testCaseId, testCaseIds),
					sql`exists (select 1 from test_suite where id = ${suiteId} and project_id = ${projectId})`
				)
			)
			.returning({ id: testSuiteItem.id });

		return Response.json({ success: true, removed: deleted.length });
	}
);
