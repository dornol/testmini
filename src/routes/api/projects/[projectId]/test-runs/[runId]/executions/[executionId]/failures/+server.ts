import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import {
	testFailureDetail,
	testExecution,
	testRun,
	testCaseVersion,
	issueLink,
	issueTrackerConfig
} from '#lib/server/db/schema.ts';
import { user } from '#lib/server/db/auth.schema.ts';
import { eq, and, sql } from 'drizzle-orm';
import { parseJsonObjectBody, parseId } from '#lib/server/auth-utils.ts';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { createFailureSchema } from '#lib/schemas/failure.schema.ts';
import { badRequest } from '#lib/server/errors.ts';
import { requireEditableRun } from '#lib/server/crud-helpers.ts';
import { addIssueComment } from '#lib/server/issue-tracker.ts';
import { childLogger } from '#lib/server/logger.ts';
import { redactSecrets } from '#lib/server/secret-redaction.ts';
import { cacheDeleteProjectAnalytics } from '#lib/server/cache.ts';

const log = childLogger('failure-issue-sync');

export const GET = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV', 'VIEWER'],
	async ({ params, projectId }) => {
		const runId = parseId(params.runId, 'run ID');
		const executionId = parseId(params.executionId, 'execution ID');

		// Verify run belongs to project
		const run = await db.query.testRun.findFirst({
			where: and(eq(testRun.id, runId), eq(testRun.projectId, projectId))
		});

		if (!run) {
			error(404, 'Test run not found');
		}

		// Verify execution belongs to run
		const execution = await db.query.testExecution.findFirst({
			where: and(eq(testExecution.id, executionId), eq(testExecution.testRunId, runId))
		});

		if (!execution) {
			error(404, 'Execution not found');
		}

		const failures = await db
			.select({
				id: testFailureDetail.id,
				errorMessage: testFailureDetail.errorMessage,
				testMethod: testFailureDetail.testMethod,
				failureEnvironment: testFailureDetail.failureEnvironment,
				stackTrace: testFailureDetail.stackTrace,
				comment: testFailureDetail.comment,
				createdBy: testFailureDetail.createdBy,
				createdAt: testFailureDetail.createdAt,
				createdByName: user.name
			})
			.from(testFailureDetail)
			.innerJoin(testExecution, eq(testFailureDetail.testExecutionId, testExecution.id))
			.innerJoin(testRun, eq(testExecution.testRunId, testRun.id))
			.leftJoin(user, eq(testFailureDetail.createdBy, user.id))
			.where(
				and(
					eq(testFailureDetail.testExecutionId, executionId),
					eq(testExecution.testRunId, runId),
					eq(testRun.projectId, projectId)
				)
			)
			.orderBy(testFailureDetail.createdAt);

		return Response.json({ failures });
	}
);

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ params, request, user, projectId }) => {
		const runId = parseId(params.runId, 'run ID');
		const executionId = parseId(params.executionId, 'execution ID');

		await requireEditableRun(runId, projectId);

		const execution = await db.query.testExecution.findFirst({
			where: and(eq(testExecution.id, executionId), eq(testExecution.testRunId, runId))
		});

		if (!execution) {
			error(404, 'Execution not found');
		}

		const body = await parseJsonObjectBody(request);
		const parsed = createFailureSchema.safeParse(body);
		if (!parsed.success) {
			return badRequest('Invalid failure detail data');
		}

		const createdFailure = await db.transaction(async (tx) => {
			const executionProjectScope = sql`exists (select 1 from test_run where id = ${runId} and project_id = ${projectId})`;
			const updatedExecutions = await tx
				.update(testExecution)
				.set({
					status: 'FAIL',
					executedBy: user.id,
					executedAt: new Date()
				})
				.where(
					and(
						eq(testExecution.id, executionId),
						eq(testExecution.testRunId, runId),
						executionProjectScope
					)
				)
				.returning({ id: testExecution.id });

			if (updatedExecutions.length === 0) {
				error(404, 'Execution not found');
			}

			const [created] = await tx
				.insert(testFailureDetail)
				.values({
					testExecutionId: executionId,
					failureEnvironment: parsed.data.failureEnvironment || null,
					testMethod: parsed.data.testMethod || null,
					errorMessage: parsed.data.errorMessage || null,
					stackTrace: parsed.data.stackTrace || null,
					comment: parsed.data.comment || null,
					createdBy: user.id
				})
				.returning({ id: testFailureDetail.id });
			return created;
		});
		if (!createdFailure) {
			error(500, 'Failed to create failure detail');
		}

		// Resolve testCaseId from testCaseVersion, then sync failure to linked issues (fire-and-forget)
		const version = await db.query.testCaseVersion.findFirst({
			where: eq(testCaseVersion.id, execution.testCaseVersionId),
			columns: { testCaseId: true }
		});
		if (version?.testCaseId) {
			syncFailureToIssues(projectId, version.testCaseId, parsed.data).catch((err) => {
				log.error(
					{ err: sanitizeIssueSyncError(err), testCaseId: version.testCaseId },
					'Failed to sync failure to external issues'
				);
			});
		}

		cacheDeleteProjectAnalytics(projectId);
		return Response.json({ success: true });
	}
);

async function syncFailureToIssues(
	projectId: number,
	testCaseId: number,
	failure: {
		errorMessage?: string;
		testMethod?: string;
		failureEnvironment?: string;
		stackTrace?: string;
		comment?: string;
	}
) {
	// Find linked issues for this test case
	const links = await db
		.select()
		.from(issueLink)
		.where(and(eq(issueLink.projectId, projectId), eq(issueLink.testCaseId, testCaseId)));

	if (links.length === 0) return;

	// Load issue tracker config
	const config = await db.query.issueTrackerConfig.findFirst({
		where: and(eq(issueTrackerConfig.projectId, projectId), eq(issueTrackerConfig.enabled, true))
	});

	if (!config) return;

	const lines = ['**Test Failure Reported**'];
	if (failure.errorMessage) lines.push(`**Error:** ${failure.errorMessage}`);
	if (failure.testMethod) lines.push(`**Method:** ${failure.testMethod}`);
	if (failure.failureEnvironment) lines.push(`**Environment:** ${failure.failureEnvironment}`);
	if (failure.comment) lines.push(`**Comment:** ${failure.comment}`);
	if (failure.stackTrace) lines.push('', '```', failure.stackTrace.slice(0, 2000), '```');
	const commentBody = lines.join('\n');

	const trackerConfig = {
		provider: config.provider,
		baseUrl: config.baseUrl,
		apiToken: config.apiToken,
		projectKey: config.projectKey,
		customTemplate: config.customTemplate as Record<string, unknown> | null
	};

	for (const link of links) {
		try {
			await addIssueComment(trackerConfig, link.externalUrl, commentBody);
		} catch (err) {
			log.warn(
				{ err: sanitizeIssueSyncError(err), linkId: link.id },
				'Failed to add comment to external issue'
			);
		}
	}
}

function sanitizeIssueSyncError(err: unknown): { message: string; name?: string } | string {
	if (err instanceof Error) {
		return {
			name: err.name,
			message: redactSecrets(err.message)
		};
	}

	return redactSecrets(String(err));
}
