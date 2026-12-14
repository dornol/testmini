import type { PageServerLoad, Actions } from './$types';
import { fail } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { environmentConfig, testRun } from '#lib/server/db/schema.ts';
import { eq, and, asc, inArray } from 'drizzle-orm';
import { requireAuth, requireProjectRole, parseId } from '#lib/server/auth-utils.ts';
import {
	createEnvironmentSchema,
	updateEnvironmentSchema
} from '#lib/schemas/environment.schema.ts';
import { cacheDelete } from '#lib/server/cache.ts';
import { getNextPosition } from '#lib/server/queries.ts';
import {
	parseOptionalFormString,
	parseOptionalTrimmedFormString,
	parsePositiveFormId
} from '#lib/server/form-utils.ts';
import { assertContentLengthUnderLimit } from '#lib/server/request-size.ts';

const MAX_ENVIRONMENT_FORM_BODY_SIZE = 16 * 1024;
const MAX_REORDER_ITEMS = 500;

function assertEnvironmentFormBodySize(request: Request): void {
	assertContentLengthUnderLimit(
		request,
		MAX_ENVIRONMENT_FORM_BODY_SIZE,
		'Environment form body is too large'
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

	const environments = await db
		.select({
			id: environmentConfig.id,
			name: environmentConfig.name,
			color: environmentConfig.color,
			position: environmentConfig.position,
			isDefault: environmentConfig.isDefault,
			baseUrl: environmentConfig.baseUrl,
			credentials: environmentConfig.credentials,
			memo: environmentConfig.memo,
			createdAt: environmentConfig.createdAt
		})
		.from(environmentConfig)
		.where(eq(environmentConfig.projectId, projectId))
		.orderBy(asc(environmentConfig.position));

	return { environments };
};

export const actions: Actions = {
	create: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN', 'QA', 'DEV']);
		assertEnvironmentFormBodySize(request);

		const formData = await request.formData();
		const name = parseOptionalTrimmedFormString(formData.get('name'));
		const color = parseOptionalFormString(formData.get('color'));
		const isDefault = formData.get('isDefault') === 'true';
		const baseUrl = parseOptionalTrimmedFormString(formData.get('baseUrl'));
		const credentials = parseOptionalTrimmedFormString(formData.get('credentials'));
		const memo = parseOptionalTrimmedFormString(formData.get('memo'));

		const parsed = createEnvironmentSchema.safeParse({
			name,
			color,
			isDefault,
			baseUrl,
			credentials,
			memo
		});
		if (!parsed.success) {
			const errors = parsed.error.flatten().fieldErrors;
			return fail(400, { errors, name, color });
		}

		const existing = await db.query.environmentConfig.findFirst({
			where: and(
				eq(environmentConfig.projectId, projectId),
				eq(environmentConfig.name, parsed.data.name)
			)
		});

		if (existing) {
			return fail(400, { duplicate: true, name, color });
		}

		const nextPos = await getNextPosition(environmentConfig, projectId);

		await db.transaction(async (tx) => {
			if (parsed.data.isDefault) {
				await tx
					.update(environmentConfig)
					.set({ isDefault: false })
					.where(eq(environmentConfig.projectId, projectId));
			}

			await tx.insert(environmentConfig).values({
				projectId,
				name: parsed.data.name,
				color: parsed.data.color,
				position: nextPos,
				isDefault: parsed.data.isDefault,
				baseUrl: parsed.data.baseUrl || null,
				credentials: parsed.data.credentials || null,
				memo: parsed.data.memo || null,
				createdBy: authUser.id
			});
		});

		cacheDelete(`project:${projectId}:environments`);
		return { created: true };
	},

	update: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN', 'QA', 'DEV']);
		assertEnvironmentFormBodySize(request);

		const formData = await request.formData();
		const environmentId = parsePositiveFormId(formData.get('environmentId'));
		const name = parseOptionalTrimmedFormString(formData.get('name'));
		const color = parseOptionalFormString(formData.get('color'));
		const isDefault = formData.get('isDefault') === 'true';
		const baseUrl = parseOptionalTrimmedFormString(formData.get('baseUrl'));
		const credentials = parseOptionalTrimmedFormString(formData.get('credentials'));
		const memo = parseOptionalTrimmedFormString(formData.get('memo'));

		const parsed = updateEnvironmentSchema.safeParse({
			environmentId,
			name,
			color,
			isDefault,
			baseUrl,
			credentials,
			memo
		});
		if (!parsed.success) {
			return fail(400, { errors: parsed.error.flatten().fieldErrors });
		}

		const existing = await db.query.environmentConfig.findFirst({
			where: eq(environmentConfig.id, parsed.data.environmentId)
		});

		if (!existing || existing.projectId !== projectId) {
			return fail(404, { error: 'Environment not found' });
		}

		const duplicate = await db.query.environmentConfig.findFirst({
			where: and(
				eq(environmentConfig.projectId, projectId),
				eq(environmentConfig.name, parsed.data.name)
			)
		});

		if (duplicate && duplicate.id !== parsed.data.environmentId) {
			return fail(400, { duplicate: true });
		}

		await db.transaction(async (tx) => {
			if (parsed.data.isDefault) {
				await tx
					.update(environmentConfig)
					.set({ isDefault: false })
					.where(eq(environmentConfig.projectId, projectId));
			}

			// If name changed, update all test runs using the old name
			if (existing.name !== parsed.data.name) {
				await tx
					.update(testRun)
					.set({ environment: parsed.data.name })
					.where(and(eq(testRun.projectId, projectId), eq(testRun.environment, existing.name)));
			}

			await tx
				.update(environmentConfig)
				.set({
					name: parsed.data.name,
					color: parsed.data.color,
					isDefault: parsed.data.isDefault,
					baseUrl: parsed.data.baseUrl || null,
					credentials: parsed.data.credentials || null,
					memo: parsed.data.memo || null
				})
				.where(
					and(
						eq(environmentConfig.id, parsed.data.environmentId),
						eq(environmentConfig.projectId, projectId)
					)
				);
		});

		cacheDelete(`project:${projectId}:environments`);
		return { updated: true };
	},

	delete: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN', 'QA', 'DEV']);
		assertEnvironmentFormBodySize(request);

		const formData = await request.formData();
		const environmentId = parsePositiveFormId(formData.get('environmentId'));

		if (!environmentId) {
			return fail(400, { error: 'Invalid environmentId' });
		}

		const existing = await db.query.environmentConfig.findFirst({
			where: eq(environmentConfig.id, environmentId)
		});

		if (!existing || existing.projectId !== projectId) {
			return fail(404, { error: 'Environment not found' });
		}

		await db
			.delete(environmentConfig)
			.where(
				and(eq(environmentConfig.id, environmentId), eq(environmentConfig.projectId, projectId))
			);

		cacheDelete(`project:${projectId}:environments`);
		return { deleted: true };
	},

	reorder: async ({ request, locals, params }) => {
		const authUser = requireAuth(locals);
		const projectId = parseId(params.projectId, 'project ID');
		await requireProjectRole(authUser, projectId, ['PROJECT_ADMIN', 'QA', 'DEV']);
		assertEnvironmentFormBodySize(request);

		const formData = await request.formData();
		const order = parseReorderIds(formData.get('order'));
		if (!order) {
			return fail(400, { error: 'Invalid order data' });
		}

		if (order.length > 0) {
			const existingEnvironments = await db
				.select({ id: environmentConfig.id })
				.from(environmentConfig)
				.where(
					and(inArray(environmentConfig.id, order), eq(environmentConfig.projectId, projectId))
				);
			if (existingEnvironments.length !== order.length) {
				return fail(400, { error: 'Some environments do not belong to this project' });
			}
		}

		await db.transaction(async (tx) => {
			for (let i = 0; i < order.length; i++) {
				await tx
					.update(environmentConfig)
					.set({ position: i })
					.where(
						and(eq(environmentConfig.id, order[i]), eq(environmentConfig.projectId, projectId))
					);
			}
		});

		cacheDelete(`project:${projectId}:environments`);
		return { reordered: true };
	}
};
