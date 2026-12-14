import type { PageServerLoad, Actions } from './$types';
import { error, redirect, fail } from '@sveltejs/kit';
import { message } from 'sveltekit-superforms';
import { childLogger } from '#lib/server/logger.ts';
import { createTeamSchema, type CreateTeamInput } from '#lib/schemas/team.schema.ts';
import { emptyForm, validateForm } from '#lib/server/form-utils.ts';
import { db } from '#lib/server/db/index.ts';
import { team, teamMember } from '#lib/server/db/schema.ts';
import { assertContentLengthUnderLimit } from '#lib/server/request-size.ts';

const log = childLogger('team-create');
const MAX_TEAM_CREATE_FORM_BODY_SIZE = 16 * 1024;

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) {
		redirect(302, '/auth/login');
	}

	const form = await emptyForm(createTeamSchema);
	return { form };
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		if (!locals.user) {
			redirect(302, '/auth/login');
		}
		assertContentLengthUnderLimit(
			request,
			MAX_TEAM_CREATE_FORM_BODY_SIZE,
			'Team create form body is too large'
		);

		const form = await validateForm(createTeamSchema, request);

		if (!form.valid) {
			return fail(400, { form });
		}

		const { name, description } = form.data as CreateTeamInput;

		const newTeam = await db
			.transaction(async (tx) => {
				const [created] = await tx
					.insert(team)
					.values({
						name,
						description: description || null,
						createdBy: locals.user!.id
					})
					.returning({ id: team.id });

				if (!created) {
					error(500, 'Failed to create team');
				}

				const [member] = await tx
					.insert(teamMember)
					.values({
						teamId: created.id,
						userId: locals.user!.id,
						role: 'OWNER'
					})
					.returning({ teamId: teamMember.teamId });

				if (!member) {
					error(500, 'Failed to create team owner membership');
				}

				return created;
			})
			.catch(() => {
				log.error({ requestId: locals.requestId }, 'Team creation transaction failed');
				return null;
			});

		if (!newTeam) return message(form, 'save_failed', { status: 500 });
		redirect(303, `/teams/${newTeam.id}`);
	}
};
