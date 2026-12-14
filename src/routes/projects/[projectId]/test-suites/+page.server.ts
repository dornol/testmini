import type { PageServerLoad } from './$types';
import { db, col } from '#lib/server/db/index.ts';
import { testSuite, user } from '#lib/server/db/schema.ts';
import { eq, sql } from 'drizzle-orm';
import { parseId } from '#lib/server/auth-utils.ts';

export const load: PageServerLoad = async ({ params, parent }) => {
	await parent();
	const projectId = parseId(params.projectId, 'project ID');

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

	return { suites };
};
