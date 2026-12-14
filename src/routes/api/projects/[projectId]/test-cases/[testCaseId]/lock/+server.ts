import { error } from '@sveltejs/kit';
import { acquireLock, releaseLock, refreshLock, getLockInfo } from '#lib/server/lock.ts';
import { parseId } from '#lib/server/auth-utils.ts';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { requireTestCase } from '#lib/server/queries.ts';

export const GET = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ params, projectId }) => {
		const tcId = parseId(params.testCaseId, 'test case ID');
		await requireTestCase(tcId, projectId);

		const info = await getLockInfo(tcId);
		return Response.json({ locked: !!info, holder: info });
	}
);

export const POST = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ params, user, projectId }) => {
		const tcId = parseId(params.testCaseId, 'test case ID');
		await requireTestCase(tcId, projectId);

		const result = await acquireLock(tcId, user.id, user.name);
		if (!result.acquired) {
			return Response.json({ acquired: false, holder: result.holder }, { status: 409 });
		}

		return Response.json({ acquired: true });
	}
);

export const PUT = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ params, user, projectId }) => {
		const tcId = parseId(params.testCaseId, 'test case ID');
		await requireTestCase(tcId, projectId);

		const refreshed = await refreshLock(tcId, user.id);
		if (!refreshed) {
			return Response.json({ refreshed: false }, { status: 409 });
		}

		return Response.json({ refreshed: true });
	}
);

export const DELETE = withProjectRole(
	['PROJECT_ADMIN', 'QA', 'DEV'],
	async ({ params, user, projectId }) => {
		const tcId = parseId(params.testCaseId, 'test case ID');
		await requireTestCase(tcId, projectId);

		await releaseLock(tcId, user.id);
		return Response.json({ released: true });
	}
);
