import { db } from '#lib/server/db/index.ts';
import {
	testRun,
	testExecution,
	testCaseVersion,
	testFailureDetail
} from '#lib/server/db/schema.ts';
import { and, eq, sql } from 'drizzle-orm';
import { notFound } from '#lib/server/errors.ts';
import { publishRunEvent } from '#lib/server/run-events.ts';
import { cacheDeleteProjectAnalytics } from '#lib/server/cache.ts';

export interface RecordedResult {
	automationKey: string;
	status: 'PASS' | 'FAIL' | 'SKIP';
	errorMessage?: string;
	duration?: number;
}

/**
 * Writes automation results into the executions an existing run already has, instead of creating a
 * run. A result whose test case is not in the run is reported back as `notInRun` and changes
 * nothing; the run is neither completed nor announced, since people are still working in it.
 */
export async function recordIntoExistingRun(input: {
	projectId: number;
	runId: number;
	createdBy: string;
	environment: string;
	results: RecordedResult[];
	/** automationKey → test case id, for the keys that match a test case of the project. */
	caseIdByKey: Map<string, number>;
}): Promise<Response> {
	const { projectId, runId, createdBy, environment, results, caseIdByKey } = input;

	const run = await db.query.testRun.findFirst({
		where: and(eq(testRun.id, runId), eq(testRun.projectId, projectId))
	});
	if (!run) return notFound('Test run not found');
	if (run.status === 'COMPLETED') {
		return Response.json({ error: 'The run is completed and cannot be changed' }, { status: 409 });
	}

	// A case can be in a run more than once (one execution per data set): every one gets the result.
	const executions = await db
		.select({ id: testExecution.id, testCaseId: testCaseVersion.testCaseId })
		.from(testExecution)
		.innerJoin(testCaseVersion, eq(testCaseVersion.id, testExecution.testCaseVersionId))
		.where(eq(testExecution.testRunId, runId));
	const executionsByCase = new Map<number, number[]>();
	for (const e of executions) {
		executionsByCase.set(e.testCaseId, [...(executionsByCase.get(e.testCaseId) ?? []), e.id]);
	}

	const now = new Date();
	const unmatched: string[] = [];
	const notInRun: string[] = [];
	const recorded: { automationKey: string; status: string; testCaseId: number }[] = [];
	const events: { executionId: number; status: 'PASS' | 'FAIL' | 'SKIPPED' }[] = [];

	await db.transaction(async (tx) => {
		for (const result of results) {
			const testCaseId = caseIdByKey.get(result.automationKey);
			if (testCaseId === undefined) {
				unmatched.push(result.automationKey);
				continue;
			}
			const ids = executionsByCase.get(testCaseId);
			if (!ids) {
				notInRun.push(result.automationKey);
				continue;
			}
			const status = result.status === 'SKIP' ? 'SKIPPED' : result.status;
			for (const executionId of ids) {
				await tx
					.update(testExecution)
					.set({
						status,
						executedBy: createdBy,
						executedAt: now,
						startedAt: now,
						completedAt: now
					})
					.where(and(eq(testExecution.id, executionId), eq(testExecution.testRunId, runId)));
				if (result.status === 'FAIL' && result.errorMessage) {
					await tx.insert(testFailureDetail).values({
						testExecutionId: executionId,
						errorMessage: result.errorMessage,
						failureEnvironment: environment,
						comment: result.duration != null ? `Duration: ${result.duration}ms` : null,
						createdBy
					});
				}
				events.push({ executionId, status });
			}
			recorded.push({ automationKey: result.automationKey, status: result.status, testCaseId });
		}

		// The first result moves a run that was only created into progress, as the status endpoint does.
		if (recorded.length > 0) {
			await tx
				.update(testRun)
				.set({ status: 'IN_PROGRESS', startedAt: now })
				.where(
					and(
						eq(testRun.id, runId),
						eq(testRun.projectId, projectId),
						eq(testRun.status, 'CREATED'),
						sql`exists (select 1 from test_execution where test_run_id = ${runId} and status != 'PENDING' limit 1)`
					)
				);
		}
	});

	for (const e of events) {
		await publishRunEvent(runId, {
			type: 'execution:updated',
			executionId: e.executionId,
			status: e.status,
			executedBy: 'Automation'
		});
	}
	cacheDeleteProjectAnalytics(projectId);

	return Response.json({ runId, matched: recorded.length, unmatched, notInRun, results: recorded });
}
