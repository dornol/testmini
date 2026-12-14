import type { PageServerLoad, Actions } from './$types';
import { fail } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { oidcProvider, oidcAccount, userPreference } from '#lib/server/db/schema.ts';
import { account, user } from '#lib/server/db/auth.schema.ts';
import { eq, and, asc } from 'drizzle-orm';
import { requireAuth } from '#lib/server/auth-utils.ts';
import { auth } from '#lib/server/auth.ts';
import { parsePositiveFormId } from '#lib/server/form-utils.ts';
import { unlinkOidcAccount } from '#lib/server/oidc-account-links.ts';
import { assertContentLengthUnderLimit } from '#lib/server/request-size.ts';
import { logger } from '#lib/server/logger.ts';

const MAX_PROFILE_NAME_LENGTH = 100;
const MAX_PASSWORD_LENGTH = 1024;
const MAX_PROFILE_FORM_BODY_SIZE = 16 * 1024;

function parseProfileName(value: FormDataEntryValue | null): string | null {
	if (typeof value !== 'string') return null;
	const name = value.trim();
	if (!name || name.length > MAX_PROFILE_NAME_LENGTH || /[\x00-\x1F\x7F]/.test(name)) {
		return null;
	}
	return name;
}

function parseRequiredText(value: FormDataEntryValue | null): string | null {
	if (typeof value !== 'string' || value.length === 0) return null;
	return value;
}

export const load: PageServerLoad = async ({ locals }) => {
	const authUser = requireAuth(locals);

	// Get user details
	const [userData] = await db
		.select({
			id: user.id,
			name: user.name,
			email: user.email,
			createdAt: user.createdAt
		})
		.from(user)
		.where(eq(user.id, authUser.id));

	// Check if user has a password-based account
	const [passwordAccount] = await db
		.select({ id: account.id })
		.from(account)
		.where(and(eq(account.userId, authUser.id), eq(account.providerId, 'credential')));

	const hasPassword = !!passwordAccount;

	// Get linked OIDC accounts
	const linkedAccounts = await db
		.select({
			id: oidcAccount.id,
			externalId: oidcAccount.externalId,
			email: oidcAccount.email,
			name: oidcAccount.name,
			providerName: oidcProvider.name,
			providerSlug: oidcProvider.slug,
			providerIconUrl: oidcProvider.iconUrl
		})
		.from(oidcAccount)
		.innerJoin(oidcProvider, eq(oidcProvider.id, oidcAccount.providerId))
		.where(eq(oidcAccount.userId, authUser.id));

	// Get available providers
	const allActiveProviders = await db
		.select({
			id: oidcProvider.id,
			name: oidcProvider.name,
			slug: oidcProvider.slug,
			iconUrl: oidcProvider.iconUrl
		})
		.from(oidcProvider)
		.where(eq(oidcProvider.enabled, true))
		.orderBy(asc(oidcProvider.displayOrder));

	const linkedProviderSlugs = new Set(linkedAccounts.map((a) => a.providerSlug));
	const availableProviders = allActiveProviders.filter((p) => !linkedProviderSlugs.has(p.slug));

	let pref:
		| {
				locale: string | null;
				theme: string | null;
				notificationSettings: { enableInApp?: boolean; mutedTypes?: string[] } | null;
		  }
		| undefined;
	try {
		pref = await db.query.userPreference.findFirst({
			where: eq(userPreference.userId, authUser.id)
		});
	} catch {
		// table may not exist yet
	}

	return {
		userData,
		hasPassword,
		linkedAccounts,
		availableProviders,
		preferences: pref ?? { locale: null, theme: null, notificationSettings: null }
	};
};

/**
 * What a failed Better Auth password change means for the user. Reading every failure as "wrong
 * password" made a rate limit or a server error look like a typo in the current password.
 */
function passwordChangeFailure(err: unknown): { status: number; code: string } {
	const { statusCode, body } = (err ?? {}) as { statusCode?: unknown; body?: { code?: unknown } };
	const status = typeof statusCode === 'number' ? statusCode : 500;
	const code = typeof body?.code === 'string' ? body.code : '';
	if (status === 429) return { status: 429, code: 'password_rate_limited' };
	if (code === 'INVALID_PASSWORD') return { status: 400, code: 'password_wrong' };
	if (code === 'PASSWORD_TOO_SHORT') {
		return { status: 400, code: 'Password must be at least 8 characters' };
	}
	if (code === 'PASSWORD_TOO_LONG') {
		return { status: 400, code: `Password must be ${MAX_PASSWORD_LENGTH} characters or less` };
	}
	if (code === 'CREDENTIAL_ACCOUNT_NOT_FOUND') return { status: 400, code: 'password_unavailable' };
	if (status >= 500) return { status: 500, code: 'password_server_error' };
	return { status: 400, code: 'password_failed' };
}

export const actions: Actions = {
	updateName: async ({ request, locals }) => {
		const authUser = requireAuth(locals);

		assertContentLengthUnderLimit(
			request,
			MAX_PROFILE_FORM_BODY_SIZE,
			'Profile form body is too large'
		);

		const formData = await request.formData();
		const name = parseProfileName(formData.get('name'));

		if (!name) {
			return fail(400, { error: 'Name is required (1-100 characters)' });
		}

		const [updated] = await db
			.update(user)
			.set({ name })
			.where(eq(user.id, authUser.id))
			.returning();
		if (!updated) {
			return fail(404, { error: 'User not found' });
		}

		return { nameSuccess: true };
	},

	changePassword: async ({ request, locals }) => {
		const authUser = requireAuth(locals);

		assertContentLengthUnderLimit(
			request,
			MAX_PROFILE_FORM_BODY_SIZE,
			'Profile form body is too large'
		);

		const formData = await request.formData();
		const currentPassword = parseRequiredText(formData.get('currentPassword'));
		const newPassword = parseRequiredText(formData.get('newPassword'));
		const confirmPassword = parseRequiredText(formData.get('confirmPassword'));

		if (!currentPassword || !newPassword || !confirmPassword) {
			return fail(400, { passwordError: 'All fields are required' });
		}

		if (newPassword !== confirmPassword) {
			return fail(400, { passwordError: 'password_mismatch' });
		}

		if (newPassword.length < 8) {
			return fail(400, { passwordError: 'Password must be at least 8 characters' });
		}
		if (newPassword.length > MAX_PASSWORD_LENGTH) {
			return fail(400, {
				passwordError: `Password must be ${MAX_PASSWORD_LENGTH} characters or less`
			});
		}

		try {
			await auth.api.changePassword({
				headers: request.headers,
				body: {
					currentPassword,
					newPassword
				}
			});
		} catch (err) {
			const failure = passwordChangeFailure(err);
			if (failure.status >= 500) logger.error({ err }, 'Password change failed');
			return fail(failure.status, { passwordError: failure.code });
		}

		return { passwordSuccess: true };
	},

	unlink: async ({ request, locals }) => {
		const authUser = requireAuth(locals);

		assertContentLengthUnderLimit(
			request,
			MAX_PROFILE_FORM_BODY_SIZE,
			'Profile form body is too large'
		);

		const formData = await request.formData();
		const accountId = parsePositiveFormId(formData.get('accountId'));
		if (!accountId) return fail(400, { error: 'Invalid account ID' });

		const result = await unlinkOidcAccount(authUser.id, accountId);
		if (!result.ok) return fail(result.status, { error: result.error });

		return { unlinkSuccess: true };
	}
};
