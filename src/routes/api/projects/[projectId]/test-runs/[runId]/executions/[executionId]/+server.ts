import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { testExecution, testFailureDetail } from '#lib/server/db/schema.ts';
import { eq, and, sql } from 'drizzle-orm';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { requireEditableRun } from '#lib/server/crud-helpers.ts';
import { parseId } from '#lib/server/auth-utils.ts';
import { cacheDeleteProjectAnalytics } from '#lib/server/cache.ts';

export const DELETE = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ params, projectId }) => {
		const runId = parseId(params.runId, 'run ID');
		const executionId = parseId(params.executionId, 'execution ID');

		await requireEditableRun(runId, projectId);

		// Verify execution belongs to run
		const execution = await db.query.testExecution.findFirst({
			where: and(eq(testExecution.id, executionId), eq(testExecution.testRunId, runId))
		});

		if (!execution) {
			error(404, 'Execution not found');
		}

		await db.transaction(async (tx) => {
			const executionProjectScope = sql`exists (select 1 from test_run where id = ${runId} and project_id = ${projectId})`;

			await tx
				.delete(testFailureDetail)
				.where(and(eq(testFailureDetail.testExecutionId, executionId), executionProjectScope));
			const [deleted] = await tx
				.delete(testExecution)
				.where(
					and(
						eq(testExecution.id, executionId),
						eq(testExecution.testRunId, runId),
						executionProjectScope
					)
				)
				.returning();

			if (!deleted) {
				error(404, 'Execution not found');
			}
		});

		cacheDeleteProjectAnalytics(projectId);
		return Response.json({ success: true });
	}
);
