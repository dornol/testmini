import type { LayoutServerLoad } from './$types';
import { redirect, error } from '@sveltejs/kit';
import { db, col } from '#lib/server/db/index.ts';
import { project, projectMember } from '#lib/server/db/schema.ts';
import { eq, and, count, sql } from 'drizzle-orm';
import { requireAuth, requireProjectAccess, parseId } from '#lib/server/auth-utils.ts';
import { loadProjectPriorities, loadProjectEnvironments } from '#lib/server/queries.ts';

export const load: LayoutServerLoad = async ({ locals, params }) => {
	const user = requireAuth(locals);
	const projectId = parseId(params.projectId, 'project ID');

	const { role: userRole } = await requireProjectAccess(user, projectId);

	const result = await db
		.select({
			id: project.id,
			name: project.name,
			description: project.description,
			active: project.active,
			createdBy: project.createdBy,
			createdAt: project.createdAt,
			memberCount:
				sql<number>`(select count(*)::int from project_member where project_id = ${col(project.id)})`.as(
					'member_count'
				)
		})
		.from(project)
		.where(eq(project.id, projectId));

	if (!result[0]) {
		error(404, 'Project not found');
	}

	const [projectPriorities, projectEnvironments] = await Promise.all([
		loadProjectPriorities(projectId),
		loadProjectEnvironments(projectId)
	]);

	return {
		project: result[0],
		userRole,
		projectPriorities,
		projectEnvironments
	};
};
