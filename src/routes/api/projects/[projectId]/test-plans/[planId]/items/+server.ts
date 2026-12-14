import { error } from '@sveltejs/kit';
import { badRequest } from '#lib/server/errors.ts';
import { db } from '#lib/server/db/index.ts';
import { testPlan, testPlanTestCase, testCase } from '#lib/server/db/schema.ts';
import { eq, and, inArray, sql } from 'drizzle-orm';
import { parseJsonBody, parseId } from '#lib/server/auth-utils.ts';
import { withProjectRole } from '#lib/server/api-handler.ts';
import {
	validatePositiveIntegerList,
	validateRequestBody
} from '#lib/server/id-list-validation.ts';

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ request, params, projectId }) => {
		const planId = parseId(params.planId, 'plan ID');

		const plan = await db.query.testPlan.findFirst({
			where: and(eq(testPlan.id, planId), eq(testPlan.projectId, projectId))
		});

		if (!plan) {
			error(404, 'Plan not found');
		}

		const bodyOrError = validateRequestBody(await parseJsonBody(request));
		if (bodyOrError instanceof Response) return bodyOrError;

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

		// Get max position
		const [maxPos] = await db
			.select({ maxPosition: sql<number>`coalesce(max(${testPlanTestCase.position}), -1)` })
			.from(testPlanTestCase)
			.where(eq(testPlanTestCase.testPlanId, planId));

		let nextPosition = (maxPos?.maxPosition ?? -1) + 1;

		const values = testCaseIds.map((tcId) => ({
			testPlanId: planId,
			testCaseId: tcId,
			position: nextPosition++
		}));
		const inserted = await db
			.insert(testPlanTestCase)
			.values(values)
			.onConflictDoNothing()
			.returning({ id: testPlanTestCase.id });

		return Response.json({ success: true, added: inserted.length });
	}
);

export const DELETE = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ request, params, projectId }) => {
		const planId = parseId(params.planId, 'plan ID');

		const plan = await db.query.testPlan.findFirst({
			where: and(eq(testPlan.id, planId), eq(testPlan.projectId, projectId))
		});

		if (!plan) {
			error(404, 'Plan not found');
		}

		const bodyOrError = validateRequestBody(await parseJsonBody(request));
		if (bodyOrError instanceof Response) return bodyOrError;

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
			.delete(testPlanTestCase)
			.where(
				and(
					eq(testPlanTestCase.testPlanId, planId),
					inArray(testPlanTestCase.testCaseId, testCaseIds),
					sql`exists (select 1 from test_plan where id = ${planId} and project_id = ${projectId})`
				)
			)
			.returning({ id: testPlanTestCase.id });

		return Response.json({ success: true, removed: deleted.length });
	}
);
