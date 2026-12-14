import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { customField } from '#lib/server/db/schema.ts';
import { eq, asc } from 'drizzle-orm';
import { withProjectAccess, withProjectRole } from '#lib/server/api-handler.ts';
import { parseJsonBody } from '#lib/server/auth-utils.ts';
import { validateCreateCustomFieldInput } from '#lib/server/custom-field-validation.ts';

export const GET = withProjectAccess(async ({ projectId }) => {
	const fields = await db
		.select()
		.from(customField)
		.where(eq(customField.projectId, projectId))
		.orderBy(asc(customField.sortOrder), asc(customField.id));

	return Response.json(fields);
});

export const POST = withProjectRole(['PROJECT_ADMIN'], async ({ request, user, projectId }) => {
	const fieldOrError = validateCreateCustomFieldInput(await parseJsonBody(request));
	if (fieldOrError instanceof Response) return fieldOrError;

	const maxOrder = await db
		.select({ max: customField.sortOrder })
		.from(customField)
		.where(eq(customField.projectId, projectId));

	const [inserted] = await db
		.insert(customField)
		.values({
			projectId,
			name: fieldOrError.name,
			fieldType: fieldOrError.fieldType,
			options: fieldOrError.options ?? null,
			required: fieldOrError.required ?? false,
			sortOrder: (maxOrder[0]?.max ?? 0) + 1,
			createdBy: user.id
		})
		.returning();

	if (!inserted) error(500, 'Failed to create custom field');

	return Response.json(inserted, { status: 201 });
});
