import type { PageServerLoad } from './$types';
import { requireAuth, requireProjectAccess, parseId } from '#lib/server/auth-utils.ts';
import { db } from '#lib/server/db/index.ts';
import { testCase, testCaseVersion } from '#lib/server/db/schema.ts';
import { eq } from 'drizzle-orm';

export const load: PageServerLoad = async ({ params, locals, parent }) => {
	await parent();
	const authUser = requireAuth(locals);
	const projectId = parseId(params.projectId, 'project ID');
	await requireProjectAccess(authUser, projectId);

	// Load all test cases for the "Link Test Case" dialog
	const allTestCases = await db
		.select({
			id: testCase.id,
			key: testCase.key,
			title: testCaseVersion.title
		})
		.from(testCase)
		.innerJoin(testCaseVersion, eq(testCase.latestVersionId, testCaseVersion.id))
		.where(eq(testCase.projectId, projectId))
		.orderBy(testCase.key);

	return { projectId, allTestCases };
};
