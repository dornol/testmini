import type { PageServerLoad } from './$types';
import { db, col } from '#lib/server/db/index.ts';
import { testRun, testExecution, user } from '#lib/server/db/schema.ts';
import { eq, count, and, sql, desc } from 'drizzle-orm';
import { parseId } from '#lib/server/auth-utils.ts';
import { parsePositiveIntegerSearchParam } from '#lib/server/search-param-validation.ts';

export const load: PageServerLoad = async ({ params, url, parent }) => {
	await parent();
	const projectId = parseId(params.projectId, 'project ID');

	const page = parsePositiveIntegerSearchParam(url.searchParams.get('page'), 1);
	const limit = parsePositiveIntegerSearchParam(url.searchParams.get('limit'), 20, { max: 50 });
	const offset = (page - 1) * limit;
	const statusFilter = url.searchParams.get('status') ?? '';

	const conditions = [eq(testRun.projectId, projectId)];
	if (statusFilter && ['CREATED', 'IN_PROGRESS', 'COMPLETED'].includes(statusFilter)) {
		conditions.push(eq(testRun.status, statusFilter as 'CREATED' | 'IN_PROGRESS' | 'COMPLETED'));
	}

	const where = and(...conditions);

	const [runs, totalResult] = await Promise.all([
		db
			.select({
				id: testRun.id,
				name: testRun.name,
				environment: testRun.environment,
				status: testRun.status,
				createdBy: user.name,
				createdAt: testRun.createdAt,
				startedAt: testRun.startedAt,
				finishedAt: testRun.finishedAt,
				retestOfRunId: testRun.retestOfRunId,
				totalCount:
					sql<number>`(select count(*)::int from test_execution where test_run_id = ${col(testRun.id)})`.as(
						'total_count'
					),
				passedCount:
					sql<number>`(select count(*)::int from test_execution where test_run_id = ${col(testRun.id)} and status = 'PASS')`.as(
						'passed_count'
					)
			})
			.from(testRun)
			.innerJoin(user, eq(testRun.createdBy, user.id))
			.where(where)
			.orderBy(desc(testRun.createdAt))
			.limit(limit)
			.offset(offset),
		db.select({ total: count() }).from(testRun).where(where)
	]);

	const total = totalResult[0]?.total ?? 0;

	return {
		runs,
		meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
		statusFilter
	};
};
