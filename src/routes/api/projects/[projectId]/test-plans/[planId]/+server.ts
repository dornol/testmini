import { error } from '@sveltejs/kit';
import { badRequest, validationError } from '#lib/server/errors.ts';
import { db } from '#lib/server/db/index.ts';
import {
	testPlan,
	testPlanTestCase,
	testCase,
	testCaseVersion,
	testRun,
	user,
	project,
	testPlanSignoff
} from '#lib/server/db/schema.ts';
import { eq, and, sql, desc } from 'drizzle-orm';
import { parseJsonObjectBody, parseId } from '#lib/server/auth-utils.ts';
import { withProjectAccess, withProjectRole } from '#lib/server/api-handler.ts';
import { updateTestPlanSchema } from '#lib/schemas/test-plan.schema.ts';
import { validateOptionalReleaseId } from '#lib/server/project-reference-validation.ts';

export const GET = withProjectAccess(async ({ params, projectId }) => {
	const planId = parseId(params.planId, 'plan ID');

	const plan = await db.query.testPlan.findFirst({
		where: and(eq(testPlan.id, planId), eq(testPlan.projectId, projectId))
	});

	if (!plan) {
		error(404, 'Plan not found');
	}

	const [[creator], items, runs] = await Promise.all([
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
			.orderBy(testRun.createdAt)
	]);

	return Response.json({
		...plan,
		createdByName: creator?.name ?? '',
		items,
		runs
	});
});

export const PATCH = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ request, params, projectId }) => {
		const planId = parseId(params.planId, 'plan ID');

		const body = await parseJsonObjectBody(request);
		const parsed = updateTestPlanSchema.safeParse(body);
		if (!parsed.success) {
			return validationError('Invalid input', parsed.error.flatten().fieldErrors);
		}

		const updates: Record<string, unknown> = {};
		if (parsed.data.name !== undefined) updates.name = parsed.data.name;
		if (parsed.data.description !== undefined) updates.description = parsed.data.description;
		if (parsed.data.status !== undefined) updates.status = parsed.data.status;
		if (parsed.data.milestone !== undefined) updates.milestone = parsed.data.milestone;
		if (parsed.data.startDate !== undefined)
			updates.startDate = parsed.data.startDate ? new Date(parsed.data.startDate) : null;
		if (parsed.data.endDate !== undefined)
			updates.endDate = parsed.data.endDate ? new Date(parsed.data.endDate) : null;
		if (parsed.data.releaseId !== undefined) updates.releaseId = parsed.data.releaseId;

		if (Object.keys(updates).length === 0) {
			return badRequest('No fields to update');
		}

		const plan = await db.query.testPlan.findFirst({
			where: and(eq(testPlan.id, planId), eq(testPlan.projectId, projectId))
		});

		if (!plan) {
			error(404, 'Plan not found');
		}

		const releaseError = await validateOptionalReleaseId(parsed.data.releaseId, projectId);
		if (releaseError) return releaseError;

		// Sign-off guard: if status → COMPLETED and project requires sign-off
		if (parsed.data.status === 'COMPLETED') {
			const [proj] = await db
				.select({ requireSignoff: project.requireSignoff })
				.from(project)
				.where(eq(project.id, projectId));

			if (proj?.requireSignoff) {
				const latestSignoff = await db
					.select({ decision: testPlanSignoff.decision })
					.from(testPlanSignoff)
					.where(eq(testPlanSignoff.testPlanId, planId))
					.orderBy(desc(testPlanSignoff.createdAt))
					.limit(1);

				if (!latestSignoff.length || latestSignoff[0].decision !== 'APPROVED') {
					return badRequest('Sign-off approval is required before completing this plan');
				}
			}
		}

		const [updated] = await db
			.update(testPlan)
			.set(updates)
			.where(and(eq(testPlan.id, planId), eq(testPlan.projectId, projectId)))
			.returning();

		if (!updated) error(404, 'Plan not found');

		return Response.json(updated);
	}
);

export const DELETE = withProjectRole(['PROJECT_ADMIN'], async ({ params, projectId }) => {
	const planId = parseId(params.planId, 'plan ID');

	const plan = await db.query.testPlan.findFirst({
		where: and(eq(testPlan.id, planId), eq(testPlan.projectId, projectId))
	});

	if (!plan) {
		error(404, 'Plan not found');
	}

	const [deleted] = await db
		.delete(testPlan)
		.where(and(eq(testPlan.id, planId), eq(testPlan.projectId, projectId)))
		.returning();

	if (!deleted) error(404, 'Plan not found');

	return Response.json({ success: true });
});
