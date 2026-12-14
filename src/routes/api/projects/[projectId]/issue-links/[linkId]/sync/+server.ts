import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { issueLink, issueTrackerConfig, testCase } from '#lib/server/db/schema.ts';
import { and, eq } from 'drizzle-orm';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { notFound, badRequest } from '#lib/server/errors.ts';
import { parseId } from '#lib/server/auth-utils.ts';
import { fetchIssueStatus } from '#lib/server/issue-tracker.ts';

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ user, projectId, params }) => {
		const linkId = parseId(params.linkId, 'link ID');

		const link = await db.query.issueLink.findFirst({
			where: and(eq(issueLink.id, linkId), eq(issueLink.projectId, projectId))
		});
		if (!link) return notFound('Issue link not found');

		if (link.provider === 'CUSTOM') {
			return badRequest('Status sync is not available for custom providers');
		}

		const config = await db.query.issueTrackerConfig.findFirst({
			where: eq(issueTrackerConfig.projectId, projectId)
		});
		if (!config) return notFound('Issue tracker not configured');

		const result = await fetchIssueStatus(
			{
				provider: config.provider,
				baseUrl: config.baseUrl,
				apiToken: config.apiToken,
				projectKey: config.projectKey,
				customTemplate: config.customTemplate as Record<string, unknown> | null
			},
			link.externalUrl,
			link.externalKey
		);

		// Auto-mark linked test case as retest needed when issue is resolved
		if (result.statusCategory === 'done' && link.testCaseId) {
			const linkedTestCaseId = link.testCaseId;
			const updated = await db.transaction(async (tx) => {
				const [updatedLink] = await tx
					.update(issueLink)
					.set({ status: result.status, statusSyncedAt: new Date() })
					.where(and(eq(issueLink.id, linkId), eq(issueLink.projectId, projectId)))
					.returning();
				if (!updatedLink) {
					error(404, 'Issue link not found');
				}

				const [updatedTestCase] = await tx
					.update(testCase)
					.set({ retestNeeded: true })
					.where(and(eq(testCase.id, linkedTestCaseId), eq(testCase.projectId, projectId)))
					.returning({ id: testCase.id });
				if (!updatedTestCase) {
					error(404, 'Test case not found');
				}

				return updatedLink;
			});
			return Response.json({ ...updated, statusCategory: result.statusCategory });
		}

		const [updated] = await db
			.update(issueLink)
			.set({ status: result.status, statusSyncedAt: new Date() })
			.where(and(eq(issueLink.id, linkId), eq(issueLink.projectId, projectId)))
			.returning();
		if (!updated) {
			error(404, 'Issue link not found');
		}

		return Response.json({ ...updated, statusCategory: result.statusCategory });
	}
);
