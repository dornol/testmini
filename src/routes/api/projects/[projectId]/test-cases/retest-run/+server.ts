import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { testCase, testRun, testExecution } from '#lib/server/db/schema.ts';
import { eq, and, inArray } from 'drizzle-orm';
import { parseJsonBody } from '#lib/server/auth-utils.ts';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { badRequest } from '#lib/server/errors.ts';
import { validateRetestRunPayload } from '#lib/server/retest-run-validation.ts';
import { cacheDeleteProjectAnalytics } from '#lib/server/cache.ts';

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ request, projectId, user: currentUser }) => {
		const payload = validateRetestRunPayload(await parseJsonBody(request));
		if (payload instanceof Response) return payload;
		const { name, environment, testCaseIds } = payload;

		// Get test cases needing retest
		let cases;
		if (testCaseIds !== undefined) {
			cases = await db
				.select({ id: testCase.id, latestVersionId: testCase.latestVersionId })
				.from(testCase)
				.where(
					and(
						eq(testCase.projectId, projectId),
						eq(testCase.retestNeeded, true),
						inArray(testCase.id, testCaseIds)
					)
				);
		} else {
			cases = await db
				.select({ id: testCase.id, latestVersionId: testCase.latestVersionId })
				.from(testCase)
				.where(and(eq(testCase.projectId, projectId), eq(testCase.retestNeeded, true)));
		}

		const validCases = cases.filter((c) => c.latestVersionId != null);
		if (validCases.length === 0) {
			return badRequest('No test cases need retesting');
		}

		const result = await db.transaction(async (tx) => {
			const [run] = await tx
				.insert(testRun)
				.values({
					projectId,
					name,
					environment,
					createdBy: currentUser.id
				})
				.returning({ id: testRun.id });
			if (!run) {
				error(500, 'Failed to create retest run');
			}

			const executionValues = validCases.map((c) => ({
				testRunId: run.id,
				testCaseVersionId: c.latestVersionId!
			}));
			const insertedExecutions = await tx
				.insert(testExecution)
				.values(executionValues)
				.returning({ id: testExecution.id });
			if (insertedExecutions.length !== executionValues.length) {
				error(500, 'Failed to create all retest executions');
			}

			// Clear retest flag on included cases
			await tx
				.update(testCase)
				.set({ retestNeeded: false })
				.where(
					and(
						eq(testCase.projectId, projectId),
						inArray(
							testCase.id,
							validCases.map((c) => c.id)
						)
					)
				);

			return run;
		});

		cacheDeleteProjectAnalytics(projectId);
		return Response.json({ runId: result.id, executionCount: validCases.length }, { status: 201 });
	}
);
