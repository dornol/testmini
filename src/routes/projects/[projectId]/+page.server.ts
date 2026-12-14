import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db/index.ts';
import {
	testCase,
	testCaseVersion,
	testRun,
	testExecution,
	user,
	dashboardLayout
} from '#lib/server/db/schema.ts';
import { eq, and, sql, desc, count } from 'drizzle-orm';
import { reconcileDashboardLayout } from '#lib/server/dashboard-layout.ts';
import { cacheGet, cacheSet } from '#lib/server/cache.ts';
import { parseId } from '#lib/server/auth-utils.ts';

interface RecentRun {
	id: number;
	name: string;
	environment: string;
	status: string;
	createdAt: Date;
	finishedAt: Date | null;
	executedCount: number;
	passCount: number;
	failCount: number;
}

interface TrendRun {
	id: number;
	name: string;
	finishedAt: Date | null;
	executedCount: number;
	passCount: number;
}

interface ActivityEntry {
	id: number;
	status: string;
	executedBy: string | null;
	executedAt: Date | null;
	testRunName: string;
	runId: number;
}

interface DashboardStats {
	stats: {
		testCaseCount: number;
		runCounts: { total: number; created: number; inProgress: number; completed: number };
		execCounts: {
			total: number;
			pass: number;
			fail: number;
			blocked: number;
			skipped: number;
			pending: number;
		};
	};
	recentRuns: RecentRun[];
	priorityCounts: Array<{ priority: string; count: number }>;
	trendRuns: TrendRun[];
	activityLog: ActivityEntry[];
}

async function loadDashboardStats(projectId: number): Promise<DashboardStats> {
	const cacheKey = `project:${projectId}:dashboard`;
	const cached = cacheGet<DashboardStats>(cacheKey);
	if (cached) return cached;

	// Test case count
	const [caseCount] = await db
		.select({ count: count() })
		.from(testCase)
		.where(eq(testCase.projectId, projectId));

	const priorityCounts = await db
		.select({ priority: testCaseVersion.priority, count: count() })
		.from(testCase)
		.innerJoin(testCaseVersion, eq(testCase.latestVersionId, testCaseVersion.id))
		.where(eq(testCase.projectId, projectId))
		.groupBy(testCaseVersion.priority)
		.orderBy(desc(count()), testCaseVersion.priority);

	// Test run counts by status
	const runStats = await db
		.select({
			status: testRun.status,
			count: count()
		})
		.from(testRun)
		.where(eq(testRun.projectId, projectId))
		.groupBy(testRun.status);

	const runCounts = {
		total: 0,
		created: 0,
		inProgress: 0,
		completed: 0
	};
	for (const r of runStats) {
		runCounts.total += r.count;
		if (r.status === 'CREATED') runCounts.created = r.count;
		else if (r.status === 'IN_PROGRESS') runCounts.inProgress = r.count;
		else if (r.status === 'COMPLETED') runCounts.completed = r.count;
	}

	// Overall execution pass rate (across all runs in project)
	const execStats = await db
		.select({
			status: testExecution.status,
			count: count()
		})
		.from(testExecution)
		.innerJoin(testRun, eq(testExecution.testRunId, testRun.id))
		.where(eq(testRun.projectId, projectId))
		.groupBy(testExecution.status);

	const execCounts = { total: 0, pass: 0, fail: 0, blocked: 0, skipped: 0, pending: 0 };
	for (const e of execStats) {
		execCounts.total += e.count;
		if (e.status === 'PASS') execCounts.pass = e.count;
		else if (e.status === 'FAIL') execCounts.fail = e.count;
		else if (e.status === 'BLOCKED') execCounts.blocked = e.count;
		else if (e.status === 'SKIPPED') execCounts.skipped = e.count;
		else if (e.status === 'PENDING') execCounts.pending = e.count;
	}

	// Recent 5 test runs with execution summary
	const recentRuns = await db
		.select({
			id: testRun.id,
			name: testRun.name,
			environment: testRun.environment,
			status: testRun.status,
			createdAt: testRun.createdAt,
			finishedAt: testRun.finishedAt,
			executedCount: sql<number>`count(case when ${testExecution.status} <> 'PENDING' then 1 end)`
				.mapWith(Number)
				.as('executed_count'),
			passCount: sql<number>`count(case when ${testExecution.status} = 'PASS' then 1 end)`.as(
				'pass_count'
			),
			failCount: sql<number>`count(case when ${testExecution.status} = 'FAIL' then 1 end)`.as(
				'fail_count'
			)
		})
		.from(testRun)
		.leftJoin(testExecution, eq(testRun.id, testExecution.testRunId))
		.where(eq(testRun.projectId, projectId))
		.groupBy(testRun.id)
		.orderBy(desc(testRun.createdAt))
		.limit(5);

	// Pass Rate Trend (last 10 completed runs)
	const trendRuns = await db
		.select({
			id: testRun.id,
			name: testRun.name,
			finishedAt: testRun.finishedAt,
			executedCount: sql<number>`count(case when ${testExecution.status} <> 'PENDING' then 1 end)`
				.mapWith(Number)
				.as('executed_count'),
			passCount: sql<number>`count(case when ${testExecution.status} = 'PASS' then 1 end)`.as(
				'pass_count'
			)
		})
		.from(testRun)
		.leftJoin(testExecution, eq(testRun.id, testExecution.testRunId))
		.where(and(eq(testRun.projectId, projectId), eq(testRun.status, 'COMPLETED')))
		.groupBy(testRun.id)
		.orderBy(desc(testRun.finishedAt))
		.limit(10);

	// Activity Log (last 20 execution changes)
	const activityLog = await db
		.select({
			id: testExecution.id,
			status: testExecution.status,
			executedBy: user.name,
			executedAt: testExecution.executedAt,
			testRunName: testRun.name,
			runId: testRun.id
		})
		.from(testExecution)
		.innerJoin(testRun, eq(testExecution.testRunId, testRun.id))
		.leftJoin(user, eq(testExecution.executedBy, user.id))
		.where(and(eq(testRun.projectId, projectId), sql`${testExecution.executedAt} IS NOT NULL`))
		.orderBy(desc(testExecution.executedAt))
		.limit(20);

	const result: DashboardStats = {
		stats: {
			testCaseCount: caseCount.count,
			runCounts,
			execCounts
		},
		recentRuns,
		priorityCounts,
		trendRuns: trendRuns.reverse(),
		activityLog
	};

	cacheSet(cacheKey, result, 5 * 60 * 1000);
	return result;
}

export const load: PageServerLoad = async ({ params, locals, parent }) => {
	await parent();
	const projectId = parseId(params.projectId, 'project ID');
	const currentUser = locals.user;

	const dashboardData = await loadDashboardStats(projectId);

	// Dashboard layout is user-specific, not cached with stats
	let savedLayout: unknown;
	if (currentUser) {
		const layoutRow = await db.query.dashboardLayout.findFirst({
			where: and(
				eq(dashboardLayout.userId, currentUser.id),
				eq(dashboardLayout.projectId, projectId)
			)
		});
		savedLayout = layoutRow?.layout;
	}

	return {
		...dashboardData,
		initialLayout: reconcileDashboardLayout(savedLayout)
	};
};
