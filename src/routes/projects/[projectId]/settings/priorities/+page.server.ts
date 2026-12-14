import type { PageServerLoad, Actions } from './$types';
import { fail } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import {
	priorityConfig,
	testCaseVersion,
	testCase,
	testCaseTemplate
} from '#lib/server/db/schema.ts';
import { eq, and, asc, sql, inArray } from 'drizzle-orm';
import { requireAuth, requireProjectRole, parseId } from '#lib/server/auth-utils.ts';
import { createPrioritySchema, updatePrioritySchema } from '#lib/schemas/priority.schema.ts';
import { cacheDelete } from '#lib/server/cache.ts';
import { getNextPosition } from '#lib/server/queries.ts';
import {
	parseOptionalFormString,
	parseOptionalTrimmedFormString,
	parsePositiveFormId
} from '#lib/server/form-utils.ts';
import { assertContentLengthUnderLimit } from '#lib/server/request-size.ts';

const MAX_PRIORITY_FORM_BODY_SIZE = 16 * 1024;
const MAX_REORDER_ITEMS = 500;

function assertPriorityFormBodySize(request: Request): void {
	assertContentLengthUnderLimit(
		request,
		MAX_PRIORITY_FORM_BODY_SIZE,
		'Priority form body is too large'
	);
}

function parseReorderIds(value: FormDataEntryValue | null): number[] | null {
	if (typeof value !== 'string') return null;

	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}

	if (!Array.isArray(parsed) || parsed.length > MAX_REORDER_ITEMS) return null;

	const seen = new Set<number>();
	for (const item of parsed) {
		if (!Number.isSafeInteger(item) || item <= 0 || seen.has(item)) return null;
		seen.add(item);
	}

	return parsed;
}

export const load: PageServerLoad = async ({ params }) => {
	const projectId = parseId(params.projectId, 'project ID');

	const priorities = await db
		.select({
			id: priorityConfig.id,
			name: priorityConfig.name,
			color: priorityConfig.color,
			position: priorityConfig.position,
			isDefault: priorityConfig.isDefault,
			createdAt: priorityConfig.createdAt
		})
		.from(priorityConfig)
		.where(eq(priorityConfig.projectId, projectId))
		.orderBy(asc(priorityConfig.position));

	return { priorities };
};

export const actions: Actions = {
	create: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN', 'QA', 'DEV']);
		assertPriorityFormBodySize(request);

		const formData = await request.formData();
		const name = parseOptionalTrimmedFormString(formData.get('name'));
		const color = parseOptionalFormString(formData.get('color'));
		const isDefault = formData.get('isDefault') === 'true';

		const parsed = createPrioritySchema.safeParse({ name, color, isDefault });
		if (!parsed.success) {
			const errors = parsed.error.flatten().fieldErrors;
			return fail(400, { errors, name, color });
		}

		// Check duplicate
		const existing = await db.query.priorityConfig.findFirst({
			where: and(eq(priorityConfig.projectId, projectId), eq(priorityConfig.name, parsed.data.name))
		});

		if (existing) {
			return fail(400, { duplicate: true, name, color });
		}

		const nextPos = await getNextPosition(priorityConfig, projectId);

		await db.transaction(async (tx) => {
			// If this is set as default, unset other defaults
			if (parsed.data.isDefault) {
				await tx
					.update(priorityConfig)
					.set({ isDefault: false })
					.where(eq(priorityConfig.projectId, projectId));
			}

			await tx.insert(priorityConfig).values({
				projectId,
				name: parsed.data.name,
				color: parsed.data.color,
				position: nextPos,
				isDefault: parsed.data.isDefault,
				createdBy: authUser.id
			});
		});

		cacheDelete(`project:${projectId}:priorities`);
		return { created: true };
	},

	update: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN', 'QA', 'DEV']);
		assertPriorityFormBodySize(request);

		const formData = await request.formData();
		const priorityId = parsePositiveFormId(formData.get('priorityId'));
		const name = parseOptionalTrimmedFormString(formData.get('name'));
		const color = parseOptionalFormString(formData.get('color'));
		const isDefault = formData.get('isDefault') === 'true';

		const parsed = updatePrioritySchema.safeParse({ priorityId, name, color, isDefault });
		if (!parsed.success) {
			return fail(400, { errors: parsed.error.flatten().fieldErrors });
		}

		const existing = await db.query.priorityConfig.findFirst({
			where: eq(priorityConfig.id, parsed.data.priorityId)
		});

		if (!existing || existing.projectId !== projectId) {
			return fail(404, { error: 'Priority not found' });
		}

		// Check duplicate name (excluding current)
		const duplicate = await db.query.priorityConfig.findFirst({
			where: and(eq(priorityConfig.projectId, projectId), eq(priorityConfig.name, parsed.data.name))
		});

		if (duplicate && duplicate.id !== parsed.data.priorityId) {
			return fail(400, { duplicate: true });
		}

		await db.transaction(async (tx) => {
			// If setting as default, unset others
			if (parsed.data.isDefault) {
				await tx
					.update(priorityConfig)
					.set({ isDefault: false })
					.where(eq(priorityConfig.projectId, projectId));
			}

			// If name changed, update all test case versions using the old name
			if (existing.name !== parsed.data.name) {
				await tx
					.update(testCaseVersion)
					.set({ priority: parsed.data.name })
					.where(
						and(
							eq(testCaseVersion.priority, existing.name),
							sql`${testCaseVersion.testCaseId} IN (SELECT id FROM test_case WHERE project_id = ${projectId})`
						)
					);
				await tx
					.update(testCaseTemplate)
					.set({ priority: parsed.data.name })
					.where(
						and(
							eq(testCaseTemplate.projectId, projectId),
							eq(testCaseTemplate.priority, existing.name)
						)
					);
			}

			await tx
				.update(priorityConfig)
				.set({
					name: parsed.data.name,
					color: parsed.data.color,
					isDefault: parsed.data.isDefault
				})
				.where(
					and(
						eq(priorityConfig.id, parsed.data.priorityId),
						eq(priorityConfig.projectId, projectId)
					)
				);
		});

		cacheDelete(`project:${projectId}:priorities`);
		return { updated: true };
	},

	delete: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN', 'QA', 'DEV']);
		assertPriorityFormBodySize(request);

		const formData = await request.formData();
		const priorityId = parsePositiveFormId(formData.get('priorityId'));

		if (!priorityId) {
			return fail(400, { error: 'Invalid priorityId' });
		}

		const existing = await db.query.priorityConfig.findFirst({
			where: eq(priorityConfig.id, priorityId)
		});

		if (!existing || existing.projectId !== projectId) {
			return fail(404, { error: 'Priority not found' });
		}

		await db
			.delete(priorityConfig)
			.where(and(eq(priorityConfig.id, priorityId), eq(priorityConfig.projectId, projectId)));

		cacheDelete(`project:${projectId}:priorities`);
		return { deleted: true };
	},

	reorder: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN', 'QA', 'DEV']);
		assertPriorityFormBodySize(request);

		const formData = await request.formData();
		const order = parseReorderIds(formData.get('order'));
		if (!order) {
			return fail(400, { error: 'Invalid order data' });
		}

		if (order.length > 0) {
			const existingPriorities = await db
				.select({ id: priorityConfig.id })
				.from(priorityConfig)
				.where(and(inArray(priorityConfig.id, order), eq(priorityConfig.projectId, projectId)));
			if (existingPriorities.length !== order.length) {
				return fail(400, { error: 'Some priorities do not belong to this project' });
			}
		}

		await db.transaction(async (tx) => {
			for (let i = 0; i < order.length; i++) {
				await tx
					.update(priorityConfig)
					.set({ position: i })
					.where(and(eq(priorityConfig.id, order[i]), eq(priorityConfig.projectId, projectId)));
			}
		});

		cacheDelete(`project:${projectId}:priorities`);
		return { reordered: true };
	}
};
