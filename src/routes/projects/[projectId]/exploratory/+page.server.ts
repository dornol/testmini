import type { PageServerLoad } from './$types';
import { db, col } from '#lib/server/db/index.ts';
import { exploratorySession, user } from '#lib/server/db/schema.ts';
import { eq, and, desc, count, sql } from 'drizzle-orm';
import { parseId } from '#lib/server/auth-utils.ts';

export const load: PageServerLoad = async ({ params, url, parent }) => {
	await parent();
	const projectId = parseId(params.projectId, 'project ID');

	const statusFilter = url.searchParams.get('status') ?? '';

	const conditions = [eq(exploratorySession.projectId, projectId)];
	if (statusFilter && ['ACTIVE', 'PAUSED', 'COMPLETED'].includes(statusFilter)) {
		conditions.push(eq(exploratorySession.status, statusFilter));
	}

	const where = and(...conditions);

	try {
		const [sessions, totalResult] = await Promise.all([
			db
				.select({
					id: exploratorySession.id,
					title: exploratorySession.title,
					charter: exploratorySession.charter,
					status: exploratorySession.status,
					startedAt: exploratorySession.startedAt,
					pausedAt: exploratorySession.pausedAt,
					pausedDuration: exploratorySession.pausedDuration,
					completedAt: exploratorySession.completedAt,
					environment: exploratorySession.environment,
					tags: exploratorySession.tags,
					createdBy: user.name,
					noteCount:
						sql<number>`(select count(*)::int from session_note where session_id = ${col(exploratorySession.id)})`.as(
							'note_count'
						)
				})
				.from(exploratorySession)
				.innerJoin(user, eq(exploratorySession.createdBy, user.id))
				.where(where)
				.orderBy(desc(exploratorySession.startedAt)),
			db.select({ total: count() }).from(exploratorySession).where(where)
		]);

		return {
			sessions,
			loadFailed: false,
			total: totalResult[0]?.total ?? 0,
			statusFilter
		};
	} catch {
		return {
			sessions: [],
			loadFailed: true,
			total: 0,
			statusFilter
		};
	}
};
