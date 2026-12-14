import { error } from '@sveltejs/kit';
import { validationError } from '#lib/server/errors.ts';
import { db, col } from '#lib/server/db/index.ts';
import { testSuite, testSuiteItem, user } from '#lib/server/db/schema.ts';
import { eq, sql } from 'drizzle-orm';
import { parseJsonObjectBody } from '#lib/server/auth-utils.ts';
import { withProjectAccess, withProjectRole } from '#lib/server/api-handler.ts';
import { createTestSuiteSchema } from '#lib/schemas/test-suite.schema.ts';
import { validateTestCaseIdsInProject } from '#lib/server/project-reference-validation.ts';

export const GET = withProjectAccess(async ({ projectId }) => {
	const suites = await db
		.select({
			id: testSuite.id,
			name: testSuite.name,
			description: testSuite.description,
			createdBy: user.name,
			createdAt: testSuite.createdAt,
			itemCount:
				sql<number>`(select count(*)::int from test_suite_item where suite_id = ${col(testSuite.id)})`.as(
					'item_count'
				)
		})
		.from(testSuite)
		.innerJoin(user, eq(testSuite.createdBy, user.id))
		.where(eq(testSuite.projectId, projectId))
		.orderBy(testSuite.name);

	return Response.json(suites);
});

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA'],
	async ({ request, user, projectId }) => {
		const body = await parseJsonObjectBody(request);
		const parsed = createTestSuiteSchema.safeParse(body);
		if (!parsed.success) {
			return validationError('Invalid input', parsed.error.flatten().fieldErrors);
		}

		const { name, description, testCaseIds } = parsed.data;

		const testCasesError = await validateTestCaseIdsInProject(testCaseIds, projectId);
		if (testCasesError) return testCasesError;

		const suite = await db.transaction(async (tx) => {
			const [created] = await tx
				.insert(testSuite)
				.values({
					projectId,
					name,
					description: description || null,
					createdBy: user.id
				})
				.returning();

			if (!created) error(500, 'Failed to create test suite');

			if (testCaseIds.length > 0) {
				const itemValues = testCaseIds.map((tcId) => ({
					suiteId: created.id,
					testCaseId: tcId
				}));
				const insertedItems = await tx
					.insert(testSuiteItem)
					.values(itemValues)
					.returning({ id: testSuiteItem.id });
				if (insertedItems.length !== itemValues.length) {
					error(500, 'Failed to create all test suite items');
				}
			}

			return created;
		});

		return Response.json({ id: suite.id }, { status: 201 });
	}
);
