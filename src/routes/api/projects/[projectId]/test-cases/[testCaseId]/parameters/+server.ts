import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { testCaseParameter } from '#lib/server/db/schema.ts';
import { eq, and, asc } from 'drizzle-orm';
import { parseJsonBody, parseId } from '#lib/server/auth-utils.ts';
import { withProjectAccess, withProjectRole } from '#lib/server/api-handler.ts';
import { requireTestCase } from '#lib/server/queries.ts';
import { badRequest } from '#lib/server/errors.ts';
import { validateCreateParameterInput } from '#lib/server/parameter-validation.ts';

export const GET = withProjectAccess(async ({ params, projectId }) => {
	const testCaseId = parseId(params.testCaseId, 'test case ID');
	await requireTestCase(testCaseId, projectId);

	const parameters = await db
		.select()
		.from(testCaseParameter)
		.where(eq(testCaseParameter.testCaseId, testCaseId))
		.orderBy(asc(testCaseParameter.orderIndex));

	return Response.json(parameters);
});

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ params, request, projectId }) => {
		const testCaseId = parseId(params.testCaseId, 'test case ID');
		await requireTestCase(testCaseId, projectId);

		const parameterOrError = validateCreateParameterInput(await parseJsonBody(request));
		if (parameterOrError instanceof Response) return parameterOrError;

		// Check uniqueness
		const existing = await db.query.testCaseParameter.findFirst({
			where: and(
				eq(testCaseParameter.testCaseId, testCaseId),
				eq(testCaseParameter.name, parameterOrError.name)
			)
		});
		if (existing) return badRequest('Parameter name already exists');

		// Get max order
		const params_list = await db
			.select({ orderIndex: testCaseParameter.orderIndex })
			.from(testCaseParameter)
			.where(eq(testCaseParameter.testCaseId, testCaseId))
			.orderBy(asc(testCaseParameter.orderIndex));
		const maxOrder =
			params_list.length > 0 ? params_list[params_list.length - 1].orderIndex + 1 : 0;

		const [param] = await db
			.insert(testCaseParameter)
			.values({ testCaseId, name: parameterOrError.name, orderIndex: maxOrder })
			.returning();

		if (!param) error(500, 'Failed to create test case parameter');

		return Response.json(param, { status: 201 });
	}
);
