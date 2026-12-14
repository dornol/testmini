import type { PageServerLoad, Actions } from './$types';
import { fail } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { oidcProvider, oidcAccount } from '#lib/server/db/schema.ts';
import { eq, count, asc } from 'drizzle-orm';
import { requireAuth, isGlobalAdmin } from '#lib/server/auth-utils.ts';
import { parsePositiveFormId } from '#lib/server/form-utils.ts';
import { assertContentLengthUnderLimit } from '#lib/server/request-size.ts';

const MAX_OIDC_PROVIDER_FORM_BODY_SIZE = 16 * 1024;

export const load: PageServerLoad = async () => {
	const providers = await db
		.select({
			id: oidcProvider.id,
			name: oidcProvider.name,
			slug: oidcProvider.slug,
			providerType: oidcProvider.providerType,
			enabled: oidcProvider.enabled,
			displayOrder: oidcProvider.displayOrder,
			createdAt: oidcProvider.createdAt,
			accountCount: count(oidcAccount.id)
		})
		.from(oidcProvider)
		.leftJoin(oidcAccount, eq(oidcAccount.providerId, oidcProvider.id))
		.groupBy(oidcProvider.id)
		.orderBy(asc(oidcProvider.displayOrder), asc(oidcProvider.name));

	return { providers };
};

export const actions: Actions = {
	toggle: async ({ request, locals }) => {
		const authUser = requireAuth(locals);
		if (!isGlobalAdmin(authUser)) {
			return fail(403, { error: 'Admin access required' });
		}

		assertContentLengthUnderLimit(
			request,
			MAX_OIDC_PROVIDER_FORM_BODY_SIZE,
			'OIDC provider form body is too large'
		);

		const formData = await request.formData();
		const providerId = parsePositiveFormId(formData.get('providerId'));
		if (!providerId) return fail(400, { error: 'Invalid provider ID' });

		const [provider] = await db
			.select({ enabled: oidcProvider.enabled })
			.from(oidcProvider)
			.where(eq(oidcProvider.id, providerId));

		if (!provider) return fail(404, { error: 'Provider not found' });

		const [updated] = await db
			.update(oidcProvider)
			.set({ enabled: !provider.enabled })
			.where(eq(oidcProvider.id, providerId))
			.returning();

		if (!updated) return fail(404, { error: 'Provider not found' });

		return { success: true, enabled: !provider.enabled };
	},

	deleteProvider: async ({ request, locals }) => {
		const authUser = requireAuth(locals);
		if (!isGlobalAdmin(authUser)) {
			return fail(403, { error: 'Admin access required' });
		}

		assertContentLengthUnderLimit(
			request,
			MAX_OIDC_PROVIDER_FORM_BODY_SIZE,
			'OIDC provider form body is too large'
		);

		const formData = await request.formData();
		const providerId = parsePositiveFormId(formData.get('providerId'));
		if (!providerId) return fail(400, { error: 'Invalid provider ID' });

		const [provider] = await db
			.select({ id: oidcProvider.id })
			.from(oidcProvider)
			.where(eq(oidcProvider.id, providerId));

		if (!provider) return fail(404, { error: 'Provider not found' });

		const [accountCount] = await db
			.select({ count: count() })
			.from(oidcAccount)
			.where(eq(oidcAccount.providerId, providerId));

		if (accountCount.count > 0) {
			const [updated] = await db
				.update(oidcProvider)
				.set({ enabled: false })
				.where(eq(oidcProvider.id, providerId))
				.returning();
			if (!updated) return fail(404, { error: 'Provider not found' });
			return { success: true, disabled: true };
		}

		const [deleted] = await db
			.delete(oidcProvider)
			.where(eq(oidcProvider.id, providerId))
			.returning();
		if (!deleted) return fail(404, { error: 'Provider not found' });
		return { success: true, deleted: true };
	}
};
