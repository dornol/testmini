import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { testRun, testExecution, testCaseVersion, testCase } from '#lib/server/db/schema.ts';
import { eq, and } from 'drizzle-orm';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { parseId } from '#lib/server/auth-utils.ts';
import { validateTestRunCopyName } from '#lib/server/test-run-copy-validation.ts';
import { cacheDeleteProjectAnalytics } from '#lib/server/cache.ts';

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ request, params, user, projectId }) => {
		const runId = parseId(params.runId, 'run ID');

		const originalRun = await db.query.testRun.findFirst({
			where: and(eq(testRun.id, runId), eq(testRun.projectId, projectId))
		});

		if (!originalRun) {
			error(404, 'Test run not found');
		}

		const nameOrError = await validateTestRunCopyName(request, `Copy of ${originalRun.name}`);
		if (nameOrError instanceof Response) return nameOrError;
		const name = nameOrError;

		// Get all executions from the original run, extract testCaseId for each
		const executions = await db
			.select({
				testCaseId: testCase.id,
				latestVersionId: testCase.latestVersionId
			})
			.from(testExecution)
			.innerJoin(testCaseVersion, eq(testExecution.testCaseVersionId, testCaseVersion.id))
			.innerJoin(testCase, eq(testCaseVersion.testCaseId, testCase.id))
			.where(and(eq(testExecution.testRunId, runId), eq(testCase.projectId, projectId)));

		const newRun = await db.transaction(async (tx) => {
			const [created] = await tx
				.insert(testRun)
				.values({
					projectId,
					name,
					environment: originalRun.environment,
					createdBy: user.id
				})
				.returning({ id: testRun.id });
			if (!created) {
				error(500, 'Failed to create cloned test run');
			}

			if (executions.length > 0) {
				const executionValues = executions
					.filter((e) => e.latestVersionId !== null)
					.map((e) => ({
						testRunId: created.id,
						testCaseVersionId: e.latestVersionId!
					}));

				if (executionValues.length > 0) {
					const insertedExecutions = await tx
						.insert(testExecution)
						.values(executionValues)
						.returning({ id: testExecution.id });
					if (insertedExecutions.length !== executionValues.length) {
						error(500, 'Failed to create all cloned test run executions');
					}
				}
			}

			return created;
		});

		cacheDeleteProjectAnalytics(projectId);
		return Response.json({ id: newRun.id });
	}
);
