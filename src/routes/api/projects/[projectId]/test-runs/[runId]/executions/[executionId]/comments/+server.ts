import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import {
	executionComment,
	testExecution,
	testRun,
	user as userTable
} from '#lib/server/db/schema.ts';
import { eq, and, asc, isNull } from 'drizzle-orm';
import { parseJsonBody, parseId } from '#lib/server/auth-utils.ts';
import { withProjectAccess, withProjectRole } from '#lib/server/api-handler.ts';
import { badRequest } from '#lib/server/errors.ts';
import {
	COMMENT_CREATE_FIELDS,
	validateCommentContent,
	validateCommentRequestBody
} from '#lib/server/crud-helpers.ts';
import { validatePositiveInteger } from '#lib/server/id-list-validation.ts';

export const GET = withProjectAccess(async ({ params, projectId }) => {
	const runId = parseId(params.runId, 'run ID');
	const executionId = parseId(params.executionId, 'execution ID');

	// Verify execution belongs to run in this project
	const exec = await db
		.select({ id: testExecution.id })
		.from(testExecution)
		.innerJoin(testRun, eq(testExecution.testRunId, testRun.id))
		.where(
			and(
				eq(testExecution.id, executionId),
				eq(testExecution.testRunId, runId),
				eq(testRun.projectId, projectId)
			)
		)
		.limit(1);

	if (exec.length === 0) error(404, 'Execution not found');

	const comments = await db
		.select({
			id: executionComment.id,
			testExecutionId: executionComment.testExecutionId,
			userId: executionComment.userId,
			content: executionComment.content,
			parentId: executionComment.parentId,
			createdAt: executionComment.createdAt,
			updatedAt: executionComment.updatedAt,
			userName: userTable.name,
			userEmail: userTable.email,
			userImage: userTable.image
		})
		.from(executionComment)
		.innerJoin(userTable, eq(executionComment.userId, userTable.id))
		.innerJoin(testExecution, eq(executionComment.testExecutionId, testExecution.id))
		.innerJoin(testRun, eq(testExecution.testRunId, testRun.id))
		.where(
			and(
				eq(executionComment.testExecutionId, executionId),
				eq(testExecution.testRunId, runId),
				eq(testRun.projectId, projectId)
			)
		)
		.orderBy(asc(executionComment.createdAt));

	return Response.json(comments);
});

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ params, request, user, projectId }) => {
		const runId = parseId(params.runId, 'run ID');
		const executionId = parseId(params.executionId, 'execution ID');

		// Verify execution belongs to run in this project
		const exec = await db
			.select({ id: testExecution.id })
			.from(testExecution)
			.innerJoin(testRun, eq(testExecution.testRunId, testRun.id))
			.where(
				and(
					eq(testExecution.id, executionId),
					eq(testExecution.testRunId, runId),
					eq(testRun.projectId, projectId)
				)
			)
			.limit(1);

		if (exec.length === 0) error(404, 'Execution not found');

		const bodyOrError = validateCommentRequestBody(
			await parseJsonBody(request),
			COMMENT_CREATE_FIELDS
		);
		if (bodyOrError instanceof Response) return bodyOrError;
		const { content: rawContent, parentId: rawParentId } = bodyOrError;

		const contentOrError = validateCommentContent(rawContent);
		if (contentOrError instanceof Response) return contentOrError;
		const content = contentOrError;

		let parentId: number | null = null;
		if (rawParentId != null) {
			const parentIdOrError = validatePositiveInteger(rawParentId, 'parentId');
			if (parentIdOrError instanceof Response) return parentIdOrError;
			parentId = parentIdOrError;

			const parent = await db.query.executionComment.findFirst({
				where: and(
					eq(executionComment.id, parentId),
					eq(executionComment.testExecutionId, executionId),
					isNull(executionComment.parentId)
				)
			});
			if (!parent) return badRequest('Parent comment not found or is already a reply');
		}

		const [inserted] = await db
			.insert(executionComment)
			.values({
				testExecutionId: executionId,
				userId: user.id,
				content,
				parentId
			})
			.returning();

		if (!inserted) error(500, 'Failed to create execution comment');

		const userData = await db.query.user.findFirst({
			where: eq(userTable.id, user.id)
		});

		return Response.json(
			{
				...inserted,
				userName: userData?.name ?? null,
				userEmail: userData?.email ?? null,
				userImage: userData?.image ?? null
			},
			{ status: 201 }
		);
	}
);
