import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb } from '#lib/server/test-helpers/mock-db.ts';

const mockDb = createMockDb();
const mockSendProjectWebhooks = vi.fn();
const mockSendEmail = vi.fn();
const mockIsEmailConfigured = vi.fn(() => false);
const mockLog = vi.hoisted(() => ({
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn()
}));

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	notification: { id: 'id' },
	userPreference: { userId: 'user_id' },
	user: { id: 'id', email: 'email' }
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b])
}));
vi.mock('#lib/server/logger.ts', () => ({
	childLogger: () => mockLog
}));
vi.mock('#lib/server/webhooks.ts', () => ({
	sendProjectWebhooks: mockSendProjectWebhooks
}));
vi.mock('#lib/server/email.ts', () => ({
	sendEmail: mockSendEmail,
	isEmailConfigured: mockIsEmailConfigured
}));

const { createNotification } = await import('./notifications');

describe('createNotification', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Default: no preferences set
		mockDb.query.userPreference = { findFirst: vi.fn().mockResolvedValue(undefined) };
		mockDb.query.user = { findFirst: vi.fn().mockResolvedValue(undefined) };
		mockIsEmailConfigured.mockReturnValue(false);
		mockSendProjectWebhooks.mockResolvedValue(undefined);
		mockSendEmail.mockResolvedValue(undefined);
	});

	it('should insert into the DB with all provided fields', async () => {
		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await createNotification({
			userId: 'user-1',
			type: 'TEST_RUN_COMPLETE',
			title: 'Test Run Finished',
			message: 'Sprint 1 run has completed',
			link: '/projects/1/runs/50',
			projectId: 1
		});

		expect(mockDb.insert).toHaveBeenCalledTimes(1);
		expect(insertChain.values).toHaveBeenCalledWith({
			userId: 'user-1',
			type: 'TEST_RUN_COMPLETE',
			title: 'Test Run Finished',
			message: 'Sprint 1 run has completed',
			link: '/projects/1/runs/50',
			projectId: 1
		});
	});

	it('should pass all fields correctly including nulls for missing optional fields', async () => {
		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await createNotification({
			userId: 'user-2',
			type: 'MENTION',
			title: 'You were mentioned',
			message: 'Someone mentioned you in a comment'
		});

		expect(insertChain.values).toHaveBeenCalledWith({
			userId: 'user-2',
			type: 'MENTION',
			title: 'You were mentioned',
			message: 'Someone mentioned you in a comment',
			link: null,
			projectId: null
		});
	});

	it('should not throw on DB error (fire-and-forget)', async () => {
		mockDb.insert.mockImplementation(() => {
			throw new Error('DB connection failed');
		});

		await expect(
			createNotification({
				userId: 'user-1',
				type: 'TEST_RUN_COMPLETE',
				title: 'Run Done',
				message: 'Your run finished'
			})
		).resolves.toBeUndefined();
	});

	it('should not throw when insert returns a rejected promise', async () => {
		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
				Promise.reject(new Error('DB write error')).then(resolve, reject)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await expect(
			createNotification({
				userId: 'user-1',
				type: 'SYSTEM',
				title: 'System alert',
				message: 'Something happened'
			})
		).resolves.toBeUndefined();
	});

	it('should redact notification params and error messages when insert fails', async () => {
		const token = 'notification-token-12345';
		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
				Promise.reject(new Error(`DB rejected Authorization: Bearer ${token}`)).then(
					resolve,
					reject
				)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await createNotification({
			userId: 'user-1',
			type: 'SYSTEM',
			title: `apiToken=${token}`,
			message: `secret=${token}`,
			link: `/projects/1?token=${token}`
		});

		const [logMeta] = mockLog.error.mock.calls[0];

		expect(logMeta.err.message).not.toContain(token);
		expect(logMeta.params.title).not.toContain(token);
		expect(logMeta.params.message).not.toContain(token);
		expect(logMeta.params.link).not.toContain(token);
	});

	it('should still call insert even without optional link and projectId', async () => {
		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await createNotification({
			userId: 'user-3',
			type: 'INFO',
			title: 'FYI',
			message: 'Just so you know'
		});

		expect(mockDb.insert).toHaveBeenCalledTimes(1);
	});

	it('should trigger sendProjectWebhooks when projectId is provided', async () => {
		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await createNotification({
			userId: 'user-1',
			type: 'TEST_RUN_COMPLETED',
			title: 'Run done',
			message: 'Sprint 1 completed',
			link: '/projects/1/test-runs/50',
			projectId: 1
		});

		expect(mockSendProjectWebhooks).toHaveBeenCalledWith(1, 'TEST_RUN_COMPLETED', {
			title: 'Run done',
			message: 'Sprint 1 completed',
			link: '/projects/1/test-runs/50'
		});
	});

	it('should not trigger sendProjectWebhooks when projectId is not provided', async () => {
		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await createNotification({
			userId: 'user-1',
			type: 'SYSTEM',
			title: 'System alert',
			message: 'Something happened'
		});

		expect(mockSendProjectWebhooks).not.toHaveBeenCalled();
	});

	it('should still trigger webhook even when DB insert fails', async () => {
		mockDb.insert.mockImplementation(() => {
			throw new Error('DB connection failed');
		});

		await createNotification({
			userId: 'user-1',
			type: 'TEST_FAILED',
			title: 'Test failed',
			message: 'TC-0001 failed',
			projectId: 1
		});

		expect(mockSendProjectWebhooks).toHaveBeenCalledWith(1, 'TEST_FAILED', {
			title: 'Test failed',
			message: 'TC-0001 failed',
			link: null
		});
	});

	it('should not leak webhook delivery rejections', async () => {
		mockSendProjectWebhooks.mockRejectedValueOnce(new Error('webhook unavailable'));

		await expect(
			createNotification({
				userId: 'user-1',
				type: 'TEST_FAILED',
				title: 'Test failed',
				message: 'TC-0001 failed',
				projectId: 1
			})
		).resolves.toBeUndefined();

		await Promise.resolve();

		expect(mockSendProjectWebhooks).toHaveBeenCalledWith(1, 'TEST_FAILED', {
			title: 'Test failed',
			message: 'TC-0001 failed',
			link: null
		});
	});

	it('should redact webhook delivery rejection errors', async () => {
		const token = 'webhook-token-12345';
		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);
		mockSendProjectWebhooks.mockRejectedValueOnce(
			new Error(`webhook failed Authorization: Bearer ${token}`)
		);

		await createNotification({
			userId: 'user-1',
			type: 'TEST_FAILED',
			title: 'Test failed',
			message: 'TC-0001 failed',
			projectId: 1
		});
		await Promise.resolve();

		const [logMeta] = mockLog.error.mock.calls[0];

		expect(logMeta.err.message).not.toContain(token);
		expect(logMeta.projectId).toBe(1);
	});

	it('should not leak email delivery rejections', async () => {
		mockIsEmailConfigured.mockReturnValue(true);
		mockDb.query.user.findFirst.mockResolvedValue({ email: 'user@example.com' });
		mockSendEmail.mockRejectedValueOnce(new Error('smtp unavailable'));

		await expect(
			createNotification({
				userId: 'user-1',
				type: 'TEST_FAILED',
				title: 'Test failed',
				message: 'TC-0001 failed',
				link: '/projects/1/test-runs/2'
			})
		).resolves.toBeUndefined();

		await Promise.resolve();

		expect(mockSendEmail).toHaveBeenCalledWith({
			to: 'user@example.com',
			subject: '[testmini] Test failed',
			text: 'TC-0001 failed\n\nView: /projects/1/test-runs/2'
		});
	});

	it('should redact email delivery rejection errors', async () => {
		const token = 'smtp-token-12345';
		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);
		mockIsEmailConfigured.mockReturnValue(true);
		mockDb.query.user.findFirst.mockResolvedValue({ email: 'user@example.com' });
		mockSendEmail.mockRejectedValueOnce(new Error(`smtp failed secret=${token}`));

		await createNotification({
			userId: 'user-1',
			type: 'TEST_FAILED',
			title: 'Test failed',
			message: 'TC-0001 failed',
			link: '/projects/1/test-runs/2'
		});
		await Promise.resolve();

		const [logMeta] = mockLog.error.mock.calls[0];

		expect(logMeta.err.message).not.toContain(token);
		expect(logMeta.userId).toBe('user-1');
	});

	// ── Notification Preferences ─────────────────────────

	it('should skip DB insert when enableInApp is false', async () => {
		mockDb.query.userPreference.findFirst.mockResolvedValue({
			notificationSettings: { enableInApp: false }
		});

		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await createNotification({
			userId: 'user-1',
			type: 'TEST_RUN_COMPLETED',
			title: 'Run done',
			message: 'Sprint 1 completed'
		});

		expect(mockDb.insert).not.toHaveBeenCalled();
	});

	it('should skip DB insert when notification type is muted', async () => {
		mockDb.query.userPreference.findFirst.mockResolvedValue({
			notificationSettings: { enableInApp: true, mutedTypes: ['TEST_FAILED'] }
		});

		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await createNotification({
			userId: 'user-1',
			type: 'TEST_FAILED',
			title: 'Test failed',
			message: 'TC-0001 failed'
		});

		expect(mockDb.insert).not.toHaveBeenCalled();
	});

	it('should insert when notification type is not in mutedTypes', async () => {
		mockDb.query.userPreference.findFirst.mockResolvedValue({
			notificationSettings: { enableInApp: true, mutedTypes: ['COMMENT_ADDED'] }
		});

		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await createNotification({
			userId: 'user-1',
			type: 'TEST_FAILED',
			title: 'Test failed',
			message: 'TC-0001 failed'
		});

		expect(mockDb.insert).toHaveBeenCalledTimes(1);
	});

	it('should still send webhooks even when in-app notifications are disabled', async () => {
		mockDb.query.userPreference.findFirst.mockResolvedValue({
			notificationSettings: { enableInApp: false }
		});

		await createNotification({
			userId: 'user-1',
			type: 'TEST_FAILED',
			title: 'Test failed',
			message: 'TC-0001 failed',
			projectId: 1
		});

		expect(mockDb.insert).not.toHaveBeenCalled();
		expect(mockSendProjectWebhooks).toHaveBeenCalledWith(1, 'TEST_FAILED', {
			title: 'Test failed',
			message: 'TC-0001 failed',
			link: null
		});
	});

	it('should insert when notificationSettings is null', async () => {
		mockDb.query.userPreference.findFirst.mockResolvedValue({
			notificationSettings: null
		});

		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await createNotification({
			userId: 'user-1',
			type: 'TEST_RUN_COMPLETED',
			title: 'Run done',
			message: 'Sprint 1 completed'
		});

		expect(mockDb.insert).toHaveBeenCalledTimes(1);
	});

	it('should not throw when preference query fails', async () => {
		mockDb.query.userPreference.findFirst.mockRejectedValue(new Error('DB error'));

		const insertChain = {
			values: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r)
		};
		mockDb.insert.mockReturnValue(insertChain as never);

		await expect(
			createNotification({
				userId: 'user-1',
				type: 'SYSTEM',
				title: 'Alert',
				message: 'Something happened'
			})
		).resolves.toBeUndefined();

		// Should still insert (preference query failed, default to insert)
		expect(mockDb.insert).toHaveBeenCalledTimes(1);
	});
});
