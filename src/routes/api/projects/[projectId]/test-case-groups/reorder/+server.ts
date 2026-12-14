import { error } from '@sveltejs/kit';
import { badRequest } from '#lib/server/errors.ts';
import { db } from '#lib/server/db/index.ts';
import { testCaseGroup } from '#lib/server/db/schema.ts';
import { eq, and, inArray } from 'drizzle-orm';
import { parseJsonBody } from '#lib/server/auth-utils.ts';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { validateGroupReorderItems, validateRequestBody } from '#lib/server/reorder-validation.ts';

export const PUT = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ request, projectId }) => {
		const bodyOrError = validateRequestBody(await parseJsonBody(request));
		if (bodyOrError instanceof Response) return bodyOrError;

		const groupsOrError = validateGroupReorderItems(bodyOrError.groups);
		if (groupsOrError instanceof Response) return groupsOrError;
		const groups = groupsOrError;

		// Validate all groups belong to the project
		const groupIds = groups.map((g) => g.id);
		if (groupIds.length > 0) {
			const existingGroups = await db
				.select({ id: testCaseGroup.id })
				.from(testCaseGroup)
				.where(and(inArray(testCaseGroup.id, groupIds), eq(testCaseGroup.projectId, projectId)));
			if (existingGroups.length !== groupIds.length) {
				return badRequest('Some groups do not belong to this project');
			}
		}

		await db.transaction(async (tx) => {
			for (const g of groups) {
				const [updated] = await tx
					.update(testCaseGroup)
					.set({ sortOrder: g.sortOrder })
					.where(and(eq(testCaseGroup.id, g.id), eq(testCaseGroup.projectId, projectId)))
					.returning({ id: testCaseGroup.id });
				if (!updated) {
					error(404, 'Test case group not found');
				}
			}
		});

		return Response.json({ success: true });
	}
);
