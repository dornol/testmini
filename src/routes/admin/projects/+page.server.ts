import type { PageServerLoad, Actions } from './$types';
import { fail } from '@sveltejs/kit';
import { db, col } from '#lib/server/db/index.ts';
import { project, projectMember } from '#lib/server/db/schema.ts';
import { eq, ilike, count, desc, sql } from 'drizzle-orm';
import { requireAuth, isGlobalAdmin } from '#lib/server/auth-utils.ts';
import { parsePositiveIntegerSearchParam } from '#lib/server/search-param-validation.ts';
import { parsePositiveFormId } from '#lib/server/form-utils.ts';
import { assertContentLengthUnderLimit } from '#lib/server/request-size.ts';

const MAX_ADMIN_PROJECT_FORM_BODY_SIZE = 16 * 1024;

export const load: PageServerLoad = async ({ url }) => {
	const pg = parsePositiveIntegerSearchParam(url.searchParams.get('page'), 1);
	const limit = 20;
	const search = url.searchParams.get('search') || '';
	const showInactive = url.searchParams.get('inactive') === 'true';

	const conditions = [];
	if (search) {
		conditions.push(ilike(project.name, `%${search}%`));
	}
	if (!showInactive) {
		conditions.push(eq(project.active, true));
	}

	const where =
		conditions.length > 0
			? conditions.length === 1
				? conditions[0]
				: sql`${conditions[0]} AND ${conditions[1]}`
			: undefined;

	const [total] = await db.select({ count: count() }).from(project).where(where);

	const projects = await db
		.select({
			id: project.id,
			name: project.name,
			active: project.active,
			createdAt: project.createdAt,
			memberCount:
				sql<number>`(select count(*)::int from project_member where project_id = ${col(project.id)})`.as(
					'member_count'
				)
		})
		.from(project)
		.where(where)
		.orderBy(desc(project.createdAt))
		.limit(limit)
		.offset((pg - 1) * limit);

	return {
		projects,
		search,
		showInactive,
		pagination: {
			page: pg,
			limit,
			total: total.count,
			totalPages: Math.ceil(total.count / limit)
		}
	};
};

export const actions: Actions = {
	toggleActive: async ({ request, locals }) => {
		const authUser = requireAuth(locals);
		if (!isGlobalAdmin(authUser)) {
			return fail(403, { error: 'Admin access required' });
		}

		assertContentLengthUnderLimit(
			request,
			MAX_ADMIN_PROJECT_FORM_BODY_SIZE,
			'Admin project form body is too large'
		);

		const formData = await request.formData();
		const projectId = parsePositiveFormId(formData.get('projectId'));
		const active = formData.get('active') === 'true';

		if (!projectId) {
			return fail(400, { error: 'Invalid project ID' });
		}

		const target = await db.query.project.findFirst({
			where: eq(project.id, projectId),
			columns: { id: true }
		});
		if (!target) {
			return fail(404, { error: 'Project not found' });
		}

		const [updated] = await db
			.update(project)
			.set({ active })
			.where(eq(project.id, projectId))
			.returning();
		if (!updated) {
			return fail(404, { error: 'Project not found' });
		}

		return { success: true };
	}
};
