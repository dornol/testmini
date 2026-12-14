import { error } from '@sveltejs/kit';
import { db, findTestCaseWithLatestVersion } from '#lib/server/db/index.ts';
import { tag, testCase, testCaseVersion, testCaseTag } from '#lib/server/db/schema.ts';
import { eq, and, sql } from 'drizzle-orm';
import { parseId } from '#lib/server/auth-utils.ts';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { cacheDeleteProjectAnalytics } from '#lib/server/cache.ts';

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ params, user, projectId }) => {
		const testCaseId = parseId(params.testCaseId, 'test case ID');

		const tc = await findTestCaseWithLatestVersion(testCaseId, projectId);

		if (!tc) {
			error(404, 'Test case not found');
		}

		if (!tc.latestVersion) {
			error(500, 'No latest version found');
		}

		const cloned = await db.transaction(async (tx) => {
			// Generate key
			const [maxResult] = await tx
				.select({ maxKey: sql<string>`max(key)`.as('max_key') })
				.from(testCase)
				.where(eq(testCase.projectId, projectId));

			let nextNum = 1;
			if (maxResult?.maxKey) {
				const match = maxResult.maxKey.match(/TC-(\d+)/);
				if (match) {
					nextNum = parseInt(match[1], 10) + 1;
				}
			}
			const newKey = `TC-${String(nextNum).padStart(4, '0')}`;

			// Compute sortOrder for same group
			const groupCondition =
				tc.groupId !== null ? eq(testCase.groupId, tc.groupId) : sql`${testCase.groupId} is null`;
			const [maxSortResult] = await tx
				.select({ maxOrder: sql<number>`coalesce(max(${testCase.sortOrder}), 0)` })
				.from(testCase)
				.where(and(eq(testCase.projectId, projectId), groupCondition));
			const sortOrder = (maxSortResult?.maxOrder ?? 0) + 1000;

			// Create new test case
			const [created] = await tx
				.insert(testCase)
				.values({
					projectId,
					key: newKey,
					groupId: tc.groupId,
					sortOrder,
					createdBy: user.id
				})
				.returning();
			if (!created) {
				error(500, 'Failed to create test case');
			}

			// Create version from latest
			const latest = tc.latestVersion!;
			const [version] = await tx
				.insert(testCaseVersion)
				.values({
					testCaseId: created.id,
					versionNo: 1,
					title: latest.title,
					precondition: latest.precondition,
					steps: latest.steps,
					expectedResult: latest.expectedResult,
					priority: latest.priority,
					updatedBy: user.id
				})
				.returning();
			if (!version) {
				error(500, 'Failed to create test case version');
			}

			// Update latestVersionId
			const [updatedTestCase] = await tx
				.update(testCase)
				.set({ latestVersionId: version.id })
				.where(and(eq(testCase.id, created.id), eq(testCase.projectId, projectId)))
				.returning({ id: testCase.id });
			if (!updatedTestCase) {
				error(404, 'Test case not found');
			}

			// Copy tags
			const tcTags = await tx
				.select({ tagId: testCaseTag.tagId })
				.from(testCaseTag)
				.innerJoin(tag, eq(testCaseTag.tagId, tag.id))
				.where(and(eq(testCaseTag.testCaseId, testCaseId), eq(tag.projectId, projectId)));

			for (const t of tcTags) {
				await tx.insert(testCaseTag).values({ testCaseId: created.id, tagId: t.tagId });
			}

			return { newTestCaseId: created.id, newKey };
		});

		cacheDeleteProjectAnalytics(projectId);
		return Response.json({ success: true, ...cloned });
	}
);
