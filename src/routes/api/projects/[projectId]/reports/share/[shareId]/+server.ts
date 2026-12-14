import { error } from '@sveltejs/kit';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { db } from '#lib/server/db/index.ts';
import { sharedReport } from '#lib/server/db/schema.ts';
import { eq, and } from 'drizzle-orm';
import { parseId } from '#lib/server/auth-utils.ts';

export const DELETE = withProjectRole(['PROJECT_ADMIN', 'QA'], async ({ params, projectId }) => {
	const shareId = parseId(params.shareId, 'share ID');

	const [deleted] = await db
		.delete(sharedReport)
		.where(and(eq(sharedReport.id, shareId), eq(sharedReport.projectId, projectId)))
		.returning();

	if (!deleted) error(404, 'Shared report not found');

	return Response.json({ success: true });
});
