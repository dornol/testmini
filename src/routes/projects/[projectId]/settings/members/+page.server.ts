import type { PageServerLoad, Actions } from './$types';
import { fail } from '@sveltejs/kit';
import { message } from 'sveltekit-superforms';
import {
	addMemberSchema,
	updateMemberRoleSchema,
	type AddMemberInput
} from '#lib/schemas/member.schema.ts';
import {
	emptyForm,
	parseOptionalFormString,
	parsePositiveFormId,
	validateForm
} from '#lib/server/form-utils.ts';
import { db } from '#lib/server/db/index.ts';
import { projectMember, user } from '#lib/server/db/schema.ts';
import { eq, and, count } from 'drizzle-orm';
import { requireAuth, requireProjectRole, parseId } from '#lib/server/auth-utils.ts';
import { logAudit } from '#lib/server/audit.ts';
import { createNotification } from '#lib/server/notifications.ts';
import { cacheDelete } from '#lib/server/cache.ts';
import { assertContentLengthUnderLimit } from '#lib/server/request-size.ts';

const MAX_PROJECT_MEMBER_FORM_BODY_SIZE = 16 * 1024;

function assertProjectMemberFormBodySize(request: Request): void {
	assertContentLengthUnderLimit(
		request,
		MAX_PROJECT_MEMBER_FORM_BODY_SIZE,
		'Project member form body is too large'
	);
}

export const load: PageServerLoad = async ({ params }) => {
	const projectId = parseId(params.projectId, 'project ID');

	const members = await db
		.select({
			id: projectMember.id,
			userId: projectMember.userId,
			role: projectMember.role,
			createdAt: projectMember.createdAt,
			userName: user.name,
			userEmail: user.email
		})
		.from(projectMember)
		.innerJoin(user, eq(projectMember.userId, user.id))
		.where(eq(projectMember.projectId, projectId))
		.orderBy(projectMember.createdAt);

	const addForm = await emptyForm(addMemberSchema);

	return { members, addForm };
};

export const actions: Actions = {
	addMember: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN']);

		assertProjectMemberFormBodySize(request);
		const form = await validateForm(addMemberSchema, request);

		if (!form.valid) {
			return fail(400, { addForm: form });
		}

		const { userId, role } = form.data as AddMemberInput;

		// Check if user is already a member
		const existing = await db.query.projectMember.findFirst({
			where: and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId))
		});

		if (existing) {
			return message(form, 'User is already a member of this project', { status: 400 });
		}

		const targetUsers = await db
			.select({ id: user.id })
			.from(user)
			.where(eq(user.id, userId))
			.limit(1);
		if (targetUsers.length === 0) {
			return message(form, 'User not found', { status: 400 });
		}

		const [created] = await db
			.insert(projectMember)
			.values({
				projectId,
				userId,
				role
			})
			.returning();
		if (!created) {
			return fail(500, { error: 'Failed to add member' });
		}

		cacheDelete(`project:${projectId}:members`);

		// Fire-and-forget audit log
		logAudit({
			userId: authUser.id,
			action: 'ADD_MEMBER',
			entityType: 'MEMBER',
			entityId: userId,
			projectId,
			metadata: { role, targetUserId: userId }
		});

		// Fire-and-forget notification
		createNotification({
			userId,
			type: 'MEMBER_ADDED',
			title: 'Added to project',
			message: `You have been added as ${role}`,
			link: `/projects/${projectId}`,
			projectId
		});

		return message(form, 'Member added successfully');
	},

	updateRole: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN']);

		assertProjectMemberFormBodySize(request);
		const formData = await request.formData();
		const memberId = parsePositiveFormId(formData.get('memberId'));
		const role = parseOptionalFormString(formData.get('role'));

		const parsed = updateMemberRoleSchema.safeParse({ memberId, role });
		if (!parsed.success) {
			return fail(400, { errors: parsed.error.flatten().fieldErrors });
		}

		const member = await db.query.projectMember.findFirst({
			where: eq(projectMember.id, parsed.data.memberId)
		});

		if (!member || member.projectId !== projectId) {
			return fail(404, { error: 'Member not found' });
		}

		if (member.role === 'PROJECT_ADMIN' && parsed.data.role !== 'PROJECT_ADMIN') {
			const [adminCount] = await db
				.select({ count: count() })
				.from(projectMember)
				.where(
					and(eq(projectMember.projectId, projectId), eq(projectMember.role, 'PROJECT_ADMIN'))
				);

			if (adminCount.count <= 1) {
				return fail(400, { error: 'Cannot demote the last project admin' });
			}
		}

		const [updated] = await db
			.update(projectMember)
			.set({ role: parsed.data.role })
			.where(
				and(eq(projectMember.id, parsed.data.memberId), eq(projectMember.projectId, projectId))
			)
			.returning();
		if (!updated) {
			return fail(404, { error: 'Member not found' });
		}

		cacheDelete(`project:${projectId}:members`);

		// Fire-and-forget audit log
		logAudit({
			userId: authUser.id,
			action: 'CHANGE_ROLE',
			entityType: 'MEMBER',
			entityId: member.userId,
			projectId,
			metadata: { memberId: parsed.data.memberId, oldRole: member.role, newRole: parsed.data.role }
		});

		return { success: true };
	},

	removeMember: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN']);

		assertProjectMemberFormBodySize(request);
		const formData = await request.formData();
		const memberId = parsePositiveFormId(formData.get('memberId'));

		if (!memberId) {
			return fail(400, { error: 'Invalid memberId' });
		}

		const member = await db.query.projectMember.findFirst({
			where: eq(projectMember.id, memberId)
		});

		if (!member || member.projectId !== projectId) {
			return fail(404, { error: 'Member not found' });
		}

		if (member.role === 'PROJECT_ADMIN') {
			const [adminCount] = await db
				.select({ count: count() })
				.from(projectMember)
				.where(
					and(eq(projectMember.projectId, projectId), eq(projectMember.role, 'PROJECT_ADMIN'))
				);

			if (adminCount.count <= 1) {
				return fail(400, { error: 'Cannot remove the last project admin' });
			}
		}

		const [deleted] = await db
			.delete(projectMember)
			.where(and(eq(projectMember.id, memberId), eq(projectMember.projectId, projectId)))
			.returning();
		if (!deleted) {
			return fail(404, { error: 'Member not found' });
		}

		cacheDelete(`project:${projectId}:members`);

		// Fire-and-forget audit log
		logAudit({
			userId: authUser.id,
			action: 'REMOVE_MEMBER',
			entityType: 'MEMBER',
			entityId: member.userId,
			projectId,
			metadata: { memberId, removedRole: member.role, targetUserId: member.userId }
		});

		return { success: true };
	}
};
