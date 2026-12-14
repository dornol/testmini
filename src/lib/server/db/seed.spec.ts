import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('#lib/server/logger.ts', () => ({
	logger: {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	}
}));

vi.mock('#lib/server/db/index.ts', () => ({
	db: {
		select: vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue(Promise.resolve([{ value: 0 }]))
		}),
		insert: vi.fn().mockReturnValue({
			values: vi.fn().mockReturnValue(Promise.resolve())
		})
	}
}));

vi.mock('#lib/server/db/auth.schema.ts', () => ({
	user: { id: 'id' },
	account: { id: 'id' }
}));

vi.mock('drizzle-orm', () => ({
	count: vi.fn()
}));

vi.mock('better-auth/crypto', () => ({
	hashPassword: vi.fn().mockResolvedValue('hashed_pw'),
	generateRandomString: vi.fn().mockReturnValue('random-id-12345')
}));

const mockEnv = vi.hoisted(() => ({}) as Record<string, string | undefined>);
vi.mock('$app/env/private', async () =>
	(await import('#lib/server/test-helpers/env-mock.ts')).envModule(() => mockEnv)
);

import { seedAdminUser } from './seed';
import { logger } from '#lib/server/logger.ts';
import { db } from '#lib/server/db/index.ts';

const mockLogger = logger as unknown as {
	info: ReturnType<typeof vi.fn>;
	warn: ReturnType<typeof vi.fn>;
	error: ReturnType<typeof vi.fn>;
};
const originalNodeEnv = process.env.NODE_ENV;

describe('seedAdminUser', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		process.env.NODE_ENV = originalNodeEnv;
		delete mockEnv.ADMIN_EMAIL;
		delete mockEnv.ADMIN_PASSWORD;
		delete mockEnv.ADMIN_NAME;
		// Default: no users exist
		vi.mocked(db.select).mockReturnValue({
			from: vi.fn().mockReturnValue(Promise.resolve([{ value: 0 }]))
		} as never);
		vi.mocked(db.insert).mockReturnValue({
			values: vi.fn().mockReturnValue(Promise.resolve())
		} as never);
	});

	afterEach(() => {
		process.env.NODE_ENV = originalNodeEnv;
	});

	it('should skip seeding when users already exist', async () => {
		vi.mocked(db.select).mockReturnValue({
			from: vi.fn().mockReturnValue(Promise.resolve([{ value: 5 }]))
		} as never);

		await seedAdminUser();

		expect(db.insert).not.toHaveBeenCalled();
	});

	it('should create admin account when no users exist', async () => {
		await seedAdminUser();

		expect(db.insert).toHaveBeenCalledTimes(2); // user + account
	});

	it('should log admin account creation message', async () => {
		await seedAdminUser();

		const allInfoCalls = mockLogger.info.mock.calls.map((c: unknown[]) => c.join(' ')).join('\n');
		expect(allInfoCalls).toContain('Admin account created');
	});

	it('should not log the password in plaintext', async () => {
		await seedAdminUser();

		const allLogCalls = [
			...mockLogger.info.mock.calls.map((c: unknown[]) => c.join(' ')),
			...mockLogger.warn.mock.calls.map((c: unknown[]) => c.join(' '))
		].join('\n');

		// Default password is 'admin1234' — it must NOT appear in logs
		expect(allLogCalls).not.toContain('admin1234');
	});

	it('should warn when using default password', async () => {
		await seedAdminUser();

		expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('default password'));
	});

	it('should log the email address', async () => {
		await seedAdminUser();

		const allInfoCalls = mockLogger.info.mock.calls.map((c: unknown[]) => c.join(' ')).join('\n');
		expect(allInfoCalls).toContain('admin@admin.local');
	});

	it('should reject default admin password in production', async () => {
		process.env.NODE_ENV = 'production';

		await expect(seedAdminUser()).rejects.toThrow('ADMIN_PASSWORD must be set');

		expect(db.insert).not.toHaveBeenCalled();
	});

	it('should reject short admin password in production', async () => {
		process.env.NODE_ENV = 'production';
		mockEnv.ADMIN_PASSWORD = 'short';

		await expect(seedAdminUser()).rejects.toThrow('at least 12 characters');

		expect(db.insert).not.toHaveBeenCalled();
	});

	it('should create admin account in production with explicit strong password', async () => {
		process.env.NODE_ENV = 'production';
		mockEnv.ADMIN_PASSWORD = 'production-secret-123';

		await seedAdminUser();

		expect(db.insert).toHaveBeenCalledTimes(2);
		expect(mockLogger.warn).not.toHaveBeenCalledWith(expect.stringContaining('default password'));
	});
});
