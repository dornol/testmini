import type { LayoutServerLoad } from './$types';
import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { team, teamMember } from '#lib/server/db/schema.ts';
import { eq, and } from 'drizzle-orm';
import { requireAuth, isGlobalAdmin, parseId } from '#lib/server/auth-utils.ts';

export const load: LayoutServerLoad = async ({ locals, params }) => {
	const user = requireAuth(locals);
	const teamId = parseId(params.teamId, 'team ID');

	const teamData = await db.query.team.findFirst({
		where: eq(team.id, teamId)
	});

	if (!teamData) {
		error(404, 'Team not found');
	}

	let userTeamRole: string | null = null;

	const globalAdmin = isGlobalAdmin(user);
	if (globalAdmin) {
		userTeamRole = 'ADMIN';
	} else {
		const membership = await db.query.teamMember.findFirst({
			where: and(eq(teamMember.teamId, teamId), eq(teamMember.userId, user.id))
		});

		if (!membership) {
			error(403, 'You do not have access to this team');
		}

		userTeamRole = membership.role;
	}

	return {
		team: teamData,
		userTeamRole,
		canDeleteTeam: globalAdmin || userTeamRole === 'OWNER'
	};
};
