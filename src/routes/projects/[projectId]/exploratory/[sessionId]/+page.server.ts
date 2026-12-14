import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db/index.ts';
import { exploratorySession, sessionNote, user } from '#lib/server/db/schema.ts';
import { eq, and, asc } from 'drizzle-orm';
import { error } from '@sveltejs/kit';
import { parseId } from '#lib/server/auth-utils.ts';

export const load: PageServerLoad = async ({ params, parent }) => {
	await parent();
	const projectId = parseId(params.projectId, 'project ID');
	const sessionId = parseId(params.sessionId, 'session ID');
	if (!Number.isFinite(projectId)) error(400, 'Invalid project ID');
	if (!Number.isFinite(sessionId)) error(400, 'Invalid session ID');

	let session;
	try {
		session = await db.query.exploratorySession.findFirst({
			where: and(eq(exploratorySession.id, sessionId), eq(exploratorySession.projectId, projectId))
		});
	} catch {
		error(500, 'Failed to load session');
	}

	if (!session) error(404, 'Session not found');

	const [notes, creator] = await Promise.all([
		db
			.select()
			.from(sessionNote)
			.where(eq(sessionNote.sessionId, sessionId))
			.orderBy(asc(sessionNote.timestamp)),
		db.query.user.findFirst({
			where: eq(user.id, session.createdBy),
			columns: { id: true, name: true, email: true }
		})
	]);

	return {
		session,
		notes,
		creator
	};
};
