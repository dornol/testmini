import { json } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { testCase } from '#lib/server/db/schema.ts';
import { eq, and } from 'drizzle-orm';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { parseJsonObjectBody, parseId } from '#lib/server/auth-utils.ts';
import { updateRiskSchema } from '#lib/schemas/risk.schema.ts';
import { computeRiskLevel } from '#lib/server/risk-matrix.ts';
import { badRequest, notFound } from '#lib/server/errors.ts';
import { cacheDeleteProjectAnalytics } from '#lib/server/cache.ts';

export const GET = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV', 'VIEWER'],
	async ({ params, projectId }) => {
		const testCaseId = parseId(params.testCaseId, 'test case ID');

		const tc = await db.query.testCase.findFirst({
			where: and(eq(testCase.id, testCaseId), eq(testCase.projectId, projectId)),
			columns: { id: true, riskImpact: true, riskLikelihood: true, riskLevel: true }
		});

		if (!tc) return notFound('Test case not found');
		return json(tc);
	}
);

export const PATCH = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ request, params, projectId }) => {
		const testCaseId = parseId(params.testCaseId, 'test case ID');

		const body = await parseJsonObjectBody(request);
		const parsed = updateRiskSchema.safeParse(body);
		if (!parsed.success) return badRequest('Invalid input');

		const { riskImpact, riskLikelihood } = parsed.data;
		const riskLevel = computeRiskLevel(riskImpact, riskLikelihood);

		const [updated] = await db
			.update(testCase)
			.set({ riskImpact, riskLikelihood, riskLevel })
			.where(and(eq(testCase.id, testCaseId), eq(testCase.projectId, projectId)))
			.returning({
				id: testCase.id,
				riskImpact: testCase.riskImpact,
				riskLikelihood: testCase.riskLikelihood,
				riskLevel: testCase.riskLevel
			});

		if (!updated) return notFound('Test case not found');
		cacheDeleteProjectAnalytics(projectId);
		return json(updated);
	}
);
