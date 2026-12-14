import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db/index.ts';
import { issueTrackerConfig } from '#lib/server/db/schema.ts';
import { eq } from 'drizzle-orm';
import { requireAuth, requireProjectRole, parseId } from '#lib/server/auth-utils.ts';

export const load: PageServerLoad = async ({ params, locals }) => {
	const authUser = requireAuth(locals);
	const projectId = parseId(params.projectId, 'project ID');
	await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN']);

	const config = await db.query.issueTrackerConfig.findFirst({
		where: eq(issueTrackerConfig.projectId, projectId)
	});

	if (!config) {
		return { issueTrackerConfig: null };
	}

	return {
		issueTrackerConfig: {
			id: config.id,
			provider: config.provider,
			baseUrl: config.baseUrl,
			projectKey: config.projectKey,
			customTemplate: config.customTemplate,
			enabled: config.enabled,
			hasApiToken: !!config.apiToken,
			hasWebhookSecret: !!config.webhookSecret,
			createdAt: config.createdAt
		}
	};
};
