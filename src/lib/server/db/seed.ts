import { db } from '#lib/server/db/index.ts';
import { user, account } from '#lib/server/db/auth.schema.ts';
import { count } from 'drizzle-orm';
import { logger } from '#lib/server/logger.ts';
import { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME } from '$app/env/private';
import { hashPassword, generateRandomString } from 'better-auth/crypto';

/**
 * Seeds the initial admin account if no users exist.
 * Development credentials default to admin@admin.local / admin1234.
 * Production must provide ADMIN_PASSWORD explicitly.
 */
export async function seedAdminUser() {
	const [{ value }] = await db.select({ value: count() }).from(user);
	if (value > 0) return;

	const email = ADMIN_EMAIL || 'admin@admin.local';
	const password = ADMIN_PASSWORD || 'admin1234';
	const name = ADMIN_NAME || 'admin';
	const isDefaultPassword = password === 'admin1234';

	if (process.env.NODE_ENV === 'production') {
		if (!ADMIN_PASSWORD || isDefaultPassword) {
			throw new Error('ADMIN_PASSWORD must be set for production admin seeding');
		}
		if (password.length < 12) {
			throw new Error('ADMIN_PASSWORD must be at least 12 characters in production');
		}
	}

	const userId = generateRandomString(32);
	const accountId = generateRandomString(32);
	const hashedPassword = await hashPassword(password);
	const now = new Date();

	await db.insert(user).values({
		id: userId,
		name,
		email,
		emailVerified: true,
		role: 'admin',
		createdAt: now,
		updatedAt: now
	});

	await db.insert(account).values({
		id: accountId,
		accountId: userId,
		providerId: 'credential',
		userId,
		password: hashedPassword,
		createdAt: now,
		updatedAt: now
	});

	logger.info('='.repeat(50));
	logger.info('  Admin account created');
	logger.info(`  Email:    ${email}`);
	if (isDefaultPassword) {
		logger.warn('  Using default password - change it immediately or set ADMIN_PASSWORD env var');
	}
	logger.info('='.repeat(50));
}
