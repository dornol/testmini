import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockUpdateReturning } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import {
	testUser,
	adminUser,
	sampleTestRun,
	sampleExecution
} from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	testExecution: {
		id: 'id',
		testRunId: 'test_run_id',
		testCaseVersionId: 'test_case_version_id',
		status: 'status',
		executedBy: 'executed_by',
		executedAt: 'executed_at'
	},
	testRun: {
		id: 'id',
		projectId: 'project_id',
		name: 'name',
		status: 'status',
		startedAt: 'started_at'
	},
	testCaseVersion: { id: 'id', testCaseId: 'test_case_id' },
	testCase: { id: 'id', key: 'key', projectId: 'project_id' },
	testCaseAssignee: { testCaseId: 'test_case_id', userId: 'user_id' }
}));
vi.mock('#lib/server/notifications.ts', () => ({ createNotification: vi.fn() }));
vi.mock('drizzle-orm', () => ({
	and: vi.fn((...args: unknown[]) => args),
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	sql: Object.assign(
		(strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
		{ raw: (s: string) => s }
	)
}));
vi.mock('#lib/server/auth-utils.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/auth-utils.ts')>(
		'#lib/server/auth-utils.ts'
	);
	return {
		...actual,
		requireProjectRole: vi.fn().mockResolvedValue({ role: 'PROJECT_ADMIN' })
	};
});
vi.mock('#lib/server/redis.ts', () => ({
	publish: vi.fn().mockResolvedValue(undefined)
}));

const { PUT } = await import('./+server');
const authUtils = await import('#lib/server/auth-utils.ts');
const redis = await import('#lib/server/redis.ts');

const PARAMS = { projectId: '1', runId: '50', executionId: '200' };

describe('/api/projects/[projectId]/test-runs/[runId]/executions/[executionId]/status', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'PROJECT_ADMIN' });
		mockDb.query.testRun.findFirst = vi.fn().mockResolvedValue(sampleTestRun);
		mockDb.query.testExecution = { findFirst: vi.fn().mockResolvedValue(sampleExecution) };
		mockDb.query.testCaseVersion = {
			findFirst: vi.fn().mockResolvedValue({ id: 1, testCaseId: 10 })
		};
		mockDb.query.testCase = { findFirst: vi.fn().mockResolvedValue({ id: 10, key: 'TC-0001' }) };

		mockUpdateReturning(mockDb, [{ id: sampleExecution.id }]);

		// Mock select for assignee lookup
		const selectChain = {
			from: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			then: (resolve: (v: unknown) => void) => Promise.resolve([]).then(resolve)
		};
		mockDb.select.mockReturnValue(selectChain as never);
	});

	describe('PUT', () => {
		it('should update execution status to PASS', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 'PASS' },
				user: adminUser
			});
			const response = await PUT(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
			expect(body.status).toBe('PASS');
			const executionUpdateChain = mockDb.update.mock.results[0]?.value as {
				where: ReturnType<typeof vi.fn>;
				returning: ReturnType<typeof vi.fn>;
			};
			expect(executionUpdateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 200],
					['test_run_id', 50],
					expect.objectContaining({ values: [50, 1] })
				])
			);
			expect(executionUpdateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 50],
					['project_id', 1],
					['status', 'CREATED']
				])
			);
			expect(executionUpdateChain.returning).toHaveBeenCalledWith({ id: 'id' });
		});

		it('should update execution status to FAIL', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 'FAIL' },
				user: adminUser
			});
			const response = await PUT(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
			expect(body.status).toBe('FAIL');
			expect(mockDb.query.testCase.findFirst).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.arrayContaining([
						['id', 10],
						['project_id', 1]
					])
				})
			);
		});

		it('should keep the status update successful when run event publish fails', async () => {
			vi.mocked(redis.publish).mockRejectedValueOnce(new Error('redis unavailable'));
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 'PASS' },
				user: adminUser
			});

			const response = await PUT(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
			expect(body.status).toBe('PASS');
			expect(redis.publish).toHaveBeenCalledWith('run:50:events', {
				type: 'execution:updated',
				executionId: 200,
				status: 'PASS',
				executedBy: adminUser.name
			});
		});

		it('should return 400 for invalid status', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 'INVALID_STATUS' },
				user: adminUser
			});
			await expect(PUT(event)).rejects.toThrow();
		});

		it('should return 400 when request body is not an object', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: ['PASS'],
				user: adminUser
			});
			const response = await PUT(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/request body/i);
		});

		it('should return 400 when status is not a string', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 1 },
				user: adminUser
			});
			await expect(PUT(event)).rejects.toThrow();
		});

		it('should return 403 for VIEWER', async () => {
			vi.mocked(authUtils.requireProjectRole).mockRejectedValue(
				Object.assign(new Error(), { status: 403, body: { message: 'Forbidden' } })
			);

			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 'PASS' },
				user: testUser
			});
			await expect(PUT(event)).rejects.toThrow();
		});

		it('should return 401 when unauthenticated', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 'PASS' },
				user: null
			});
			await expect(PUT(event)).rejects.toThrow();
		});

		it('should return 403 when run is COMPLETED', async () => {
			mockDb.query.testRun.findFirst = vi.fn().mockResolvedValue({
				...sampleTestRun,
				status: 'COMPLETED'
			});

			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 'PASS' },
				user: adminUser
			});
			await expect(PUT(event)).rejects.toThrow();
		});

		it('should return 404 when run not found', async () => {
			mockDb.query.testRun.findFirst = vi.fn().mockResolvedValue(null);

			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 'PASS' },
				user: adminUser
			});
			await expect(PUT(event)).rejects.toThrow();
		});

		it('should return 404 when execution not found', async () => {
			mockDb.query.testExecution = { findFirst: vi.fn().mockResolvedValue(null) };

			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 'PASS' },
				user: adminUser
			});
			await expect(PUT(event)).rejects.toThrow();
		});

		it('should return 404 without side effects when execution disappears before update', async () => {
			mockUpdateReturning(mockDb, []);

			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { status: 'FAIL' },
				user: adminUser
			});

			await expect(PUT(event)).rejects.toThrow();
			expect(mockDb.update).toHaveBeenCalledTimes(1);
			expect(redis.publish).not.toHaveBeenCalled();
		});

		it('should accept all valid statuses', async () => {
			const validStatuses = ['PASS', 'FAIL', 'BLOCKED', 'SKIPPED', 'PENDING'];
			for (const status of validStatuses) {
				vi.clearAllMocks();
				mockDb.query.testRun.findFirst = vi.fn().mockResolvedValue(sampleTestRun);
				mockDb.query.testExecution = { findFirst: vi.fn().mockResolvedValue(sampleExecution) };
				mockDb.query.testCaseVersion = {
					findFirst: vi.fn().mockResolvedValue({ id: 1, testCaseId: 10 })
				};
				mockDb.query.testCase = {
					findFirst: vi.fn().mockResolvedValue({ id: 10, key: 'TC-0001' })
				};

				mockUpdateReturning(mockDb, [{ id: sampleExecution.id }]);

				const selectChain = {
					from: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					then: (resolve: (v: unknown) => void) => Promise.resolve([]).then(resolve)
				};
				mockDb.select.mockReturnValue(selectChain as never);

				const event = createMockEvent({
					method: 'PUT',
					params: PARAMS,
					body: { status },
					user: adminUser
				});
				const response = await PUT(event);
				const body = await response.json();

				expect(response.status).toBe(200);
				expect(body.status).toBe(status);
			}
		});
	});
});
