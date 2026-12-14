import { error } from '@sveltejs/kit';
import { conflict } from '#lib/server/errors.ts';
import { db } from '#lib/server/db/index.ts';
import { testCaseGroup, testCase } from '#lib/server/db/schema.ts';
import { eq, sql, count, asc } from 'drizzle-orm';
import { parseJsonBody } from '#lib/server/auth-utils.ts';
import { withProjectAccess, withProjectRole } from '#lib/server/api-handler.ts';
import { validateCreateTestCaseGroupInput } from '#lib/server/test-case-group-validation.ts';

export const GET = withProjectAccess(async ({ projectId }) => {
	const groups = await db
		.select({
			id: testCaseGroup.id,
			name: testCaseGroup.name,
			sortOrder: testCaseGroup.sortOrder,
			color: testCaseGroup.color,
			testCaseCount: count(testCase.id)
		})
		.from(testCaseGroup)
		.leftJoin(testCase, eq(testCase.groupId, testCaseGroup.id))
		.where(eq(testCaseGroup.projectId, projectId))
		.groupBy(testCaseGroup.id)
		.orderBy(asc(testCaseGroup.sortOrder));

	return Response.json(groups);
});

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ request, user, projectId }) => {
		const groupOrError = validateCreateTestCaseGroupInput(await parseJsonBody(request));
		if (groupOrError instanceof Response) return groupOrError;
		const { name, color } = groupOrError;

		// Check uniqueness
		const existing = await db.query.testCaseGroup.findFirst({
			where: (g, { and, eq }) => and(eq(g.projectId, projectId), eq(g.name, name))
		});
		if (existing) {
			return conflict('A group with this name already exists');
		}

		// Get max sortOrder
		const [maxResult] = await db
			.select({ maxOrder: sql<number>`coalesce(max(${testCaseGroup.sortOrder}), 0)` })
			.from(testCaseGroup)
			.where(eq(testCaseGroup.projectId, projectId));

		const [created] = await db
			.insert(testCaseGroup)
			.values({
				projectId,
				name,
				sortOrder: (maxResult?.maxOrder ?? 0) + 1000,
				color,
				createdBy: user.id
			})
			.returning();

		if (!created) error(500, 'Failed to create test case group');

		return Response.json(created, { status: 201 });
	}
);
