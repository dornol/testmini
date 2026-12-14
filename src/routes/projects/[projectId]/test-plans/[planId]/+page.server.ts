import type { PageServerLoad } from './$types';
import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import {
	testPlan,
	testPlanTestCase,
	testCase,
	testCaseVersion,
	testRun,
	user,
	testPlanSignoff,
	project,
	release
} from '#lib/server/db/schema.ts';
import { eq, and, sql } from 'drizzle-orm';
import { parseId } from '#lib/server/auth-utils.ts';

export const load: PageServerLoad = async ({ params, parent }) => {
	await parent();
	const projectId = parseId(params.projectId, 'project ID');
	const planId = parseId(params.planId, 'plan ID');

	const plan = await db.query.testPlan.findFirst({
		where: and(eq(testPlan.id, planId), eq(testPlan.projectId, projectId))
	});

	if (!plan) {
		error(404, 'Plan not found');
	}

	const [[creator], items, runs, allTestCases, signoffs, [proj], releases] = await Promise.all([
		db.select({ name: user.name }).from(user).where(eq(user.id, plan.createdBy)),
		db
			.select({
				id: testPlanTestCase.id,
				testCaseId: testCase.id,
				key: testCase.key,
				title: testCaseVersion.title,
				priority: testCaseVersion.priority,
				position: testPlanTestCase.position
			})
			.from(testPlanTestCase)
			.innerJoin(testCase, eq(testPlanTestCase.testCaseId, testCase.id))
			.innerJoin(testCaseVersion, eq(testCase.latestVersionId, testCaseVersion.id))
			.where(and(eq(testPlanTestCase.testPlanId, planId), eq(testCase.projectId, projectId)))
			.orderBy(testPlanTestCase.position),
		db
			.select({
				id: testRun.id,
				name: testRun.name,
				status: testRun.status,
				environment: testRun.environment,
				createdAt: testRun.createdAt
			})
			.from(testRun)
			.where(and(eq(testRun.testPlanId, planId), eq(testRun.projectId, projectId)))
			.orderBy(testRun.createdAt),
		db
			.select({
				id: testCase.id,
				key: testCase.key,
				title: testCaseVersion.title,
				priority: testCaseVersion.priority
			})
			.from(testCase)
			.innerJoin(testCaseVersion, eq(testCase.latestVersionId, testCaseVersion.id))
			.where(eq(testCase.projectId, projectId))
			.orderBy(testCase.key),
		db
			.select({
				id: testPlanSignoff.id,
				decision: testPlanSignoff.decision,
				comment: testPlanSignoff.comment,
				createdAt: testPlanSignoff.createdAt,
				userName: user.name
			})
			.from(testPlanSignoff)
			.innerJoin(user, eq(testPlanSignoff.userId, user.id))
			.where(eq(testPlanSignoff.testPlanId, planId))
			.orderBy(testPlanSignoff.createdAt),
		db
			.select({ requireSignoff: project.requireSignoff })
			.from(project)
			.where(eq(project.id, projectId)),
		db
			.select({ id: release.id, name: release.name, version: release.version })
			.from(release)
			.where(eq(release.projectId, projectId))
	]);

	return {
		plan: { ...plan, createdByName: creator?.name ?? '' },
		items,
		runs,
		allTestCases,
		signoffs,
		requireSignoff: proj?.requireSignoff ?? false,
		releases
	};
};
