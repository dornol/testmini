import type { PageServerLoad, Actions } from './$types';
import { error, fail, redirect } from '@sveltejs/kit';
import { message } from 'sveltekit-superforms';
import { addTeamMemberSchema } from '#lib/schemas/team.schema.ts';
import { emptyForm, validateForm, parsePositiveFormId } from '#lib/server/form-utils.ts';
import { db } from '#lib/server/db/index.ts';
import { teamMember, user } from '#lib/server/db/schema.ts';
import { eq, and, count } from 'drizzle-orm';
import { requireAuth, isGlobalAdmin, parseId } from '#lib/server/auth-utils.ts';
import { loadTeamMembers } from '#lib/server/queries.ts';
import { assertContentLengthUnderLimit } from '#lib/server/request-size.ts';

const TEAM_ROLES = ['OWNER', 'ADMIN', 'MEMBER'] as const;
type TeamRole = (typeof TEAM_ROLES)[number];
const MAX_TEAM_MEMBER_FORM_BODY_SIZE = 16 * 1024;

function assertTeamMemberFormBodySize(request: Request): void {
	assertContentLengthUnderLimit(
		request,
		MAX_TEAM_MEMBER_FORM_BODY_SIZE,
		'Team member form body is too large'
	);
}

function parseTeamRole(value: FormDataEntryValue | null): TeamRole | null {
	if (typeof value !== 'string') return null;
	return TEAM_ROLES.includes(value as TeamRole) ? (value as TeamRole) : null;
}

async function requireTeamAdmin(authUser: NonNullable<App.Locals['user']>, teamId: number) {
	if (isGlobalAdmin(authUser)) return;
	const membership = await db.query.teamMember.findFirst({
		where: and(eq(teamMember.teamId, teamId), eq(teamMember.userId, authUser.id))
	});
	if (!membership || (membership.role !== 'OWNER' && membership.role !== 'ADMIN')) {
		error(403, 'Insufficient permissions');
	}
}

export const load: PageServerLoad = async ({ params, parent }) => {
	await parent();
	const teamId = parseId(params.teamId, 'team ID');

	const members = await loadTeamMembers(teamId);

	const addForm = await emptyForm(addTeamMemberSchema);

	return { members, addForm };
};

export const actions: Actions = {
	addMember: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const teamId = parseId(params.teamId, 'team ID');
		await requireTeamAdmin(authUser, teamId);

		assertTeamMemberFormBodySize(request);
		const form = await validateForm(addTeamMemberSchema, request);

		if (!form.valid) {
			return fail(400, { addForm: form });
		}

		const { userId, role } = form.data as { userId: string; role: 'OWNER' | 'ADMIN' | 'MEMBER' };

		// Check if user is already a member
		const existing = await db.query.teamMember.findFirst({
			where: and(eq(teamMember.teamId, teamId), eq(teamMember.userId, userId))
		});

		if (existing) {
			return message(form, 'User is already a member of this team', { status: 400 });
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
			.insert(teamMember)
			.values({
				teamId,
				userId,
				role
			})
			.returning();
		if (!created) {
			return fail(500, { error: 'Failed to add member' });
		}

		return message(form, 'Member added successfully');
	},

	updateRole: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const teamId = parseId(params.teamId, 'team ID');
		await requireTeamAdmin(authUser, teamId);

		assertTeamMemberFormBodySize(request);
		const formData = await request.formData();
		const memberId = parsePositiveFormId(formData.get('memberId'));
		const role = parseTeamRole(formData.get('role'));

		if (!memberId || !role) {
			return fail(400, { error: 'Invalid memberId or role' });
		}

		const member = await db.query.teamMember.findFirst({
			where: eq(teamMember.id, memberId)
		});

		if (!member || member.teamId !== teamId) {
			return fail(404, { error: 'Member not found' });
		}

		// Prevent demoting the last owner
		if (member.role === 'OWNER' && role !== 'OWNER') {
			const [ownerCount] = await db
				.select({ count: count() })
				.from(teamMember)
				.where(and(eq(teamMember.teamId, teamId), eq(teamMember.role, 'OWNER')));

			if (ownerCount.count <= 1) {
				return fail(400, { error: 'Cannot demote the last team owner' });
			}
		}

		const [updated] = await db
			.update(teamMember)
			.set({ role })
			.where(and(eq(teamMember.id, memberId), eq(teamMember.teamId, teamId)))
			.returning();
		if (!updated) {
			return fail(404, { error: 'Member not found' });
		}

		return { success: true };
	},

	removeMember: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const teamId = parseId(params.teamId, 'team ID');
		await requireTeamAdmin(authUser, teamId);

		assertTeamMemberFormBodySize(request);
		const formData = await request.formData();
		const memberId = parsePositiveFormId(formData.get('memberId'));

		if (!memberId) {
			return fail(400, { error: 'Invalid memberId' });
		}

		const member = await db.query.teamMember.findFirst({
			where: eq(teamMember.id, memberId)
		});

		if (!member || member.teamId !== teamId) {
			return fail(404, { error: 'Member not found' });
		}

		// Prevent removing the last owner
		if (member.role === 'OWNER') {
			const [ownerCount] = await db
				.select({ count: count() })
				.from(teamMember)
				.where(and(eq(teamMember.teamId, teamId), eq(teamMember.role, 'OWNER')));

			if (ownerCount.count <= 1) {
				return fail(400, { error: 'Cannot remove the last team owner' });
			}
		}

		const [deleted] = await db
			.delete(teamMember)
			.where(and(eq(teamMember.id, memberId), eq(teamMember.teamId, teamId)))
			.returning();
		if (!deleted) {
			return fail(404, { error: 'Member not found' });
		}

		if (member.userId === authUser.id && !isGlobalAdmin(authUser)) redirect(303, '/teams');

		return { success: true };
	}
};
