import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockSelectResult } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();
// The create-run endpoint uses db.query.testPlan.findFirst
(mockDb.query as Record<string, unknown>).testPlan = { findFirst: vi.fn() };

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	testPlan: { id: 'id', projectId: 'project_id' },
	testPlanTestCase: {
		testPlanId: 'test_plan_id',
		testCaseId: 'test_case_id',
		position: 'position'
	},
	testCase: { id: 'id', projectId: 'project_id', latestVersionId: 'latest_version_id' },
	testCaseDataSet: {
		id: 'id',
		testCaseId: 'test_case_id',
		orderIndex: 'order_index',
		values: 'values'
	},
	testRun: {
		id: 'id',
		projectId: 'project_id',
		name: 'name',
		environment: 'environment',
		createdBy: 'created_by',
		testPlanId: 'test_plan_id'
	},
	testExecution: {
		id: 'id',
		testRunId: 'test_run_id',
		testCaseVersionId: 'test_case_version_id',
		dataSetId: 'data_set_id',
		parameterValues: 'parameter_values'
	}
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args),
	inArray: vi.fn((a: unknown, b: unknown[]) => ['inArray', a, b])
}));

vi.mock('#lib/server/auth-utils.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/auth-utils.ts')>(
		'#lib/server/auth-utils.ts'
	);
	return {
		...actual,
		requireProjectRole: vi.fn().mockResolvedValue({ role: 'QA' })
	};
});

const { POST } = await import('./+server');
const authUtils = await import('#lib/server/auth-utils.ts');

const PARAMS = { projectId: '1', planId: '1' };

const samplePlan = { id: 1, projectId: 1, name: 'Sprint 1 Plan', status: 'DRAFT' };

function chainableResult(result: unknown[]) {
	const chain: Record<string, unknown> = {};
	for (const method of ['values', 'returning']) {
		chain[method] = vi.fn().mockReturnValue(chain);
	}
	chain.then = (resolve: (value: unknown) => void) => Promise.resolve(result).then(resolve);
	return chain;
}

describe('/api/projects/[projectId]/test-plans/[planId]/create-run', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'QA' });
		vi.mocked(
			(mockDb.query as Record<string, { findFirst: ReturnType<typeof vi.fn> }>).testPlan.findFirst
		).mockResolvedValue(samplePlan);
	});

	it('should create a test run from plan', async () => {
		// Mock plan items query
		let selectCall = 0;
		const dataSetWhere = vi.fn().mockReturnThis();
		mockDb.select.mockImplementation(() => {
			selectCall++;
			if (selectCall === 1) {
				// plan items
				return {
					from: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					orderBy: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) =>
						Promise.resolve([{ testCaseId: 10 }, { testCaseId: 11 }]).then(r)
				} as never;
			} else if (selectCall === 2) {
				// selected cases with latest versions
				return {
					from: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) =>
						Promise.resolve([
							{ id: 10, latestVersionId: 100 },
							{ id: 11, latestVersionId: 101 }
						]).then(r)
				} as never;
			} else {
				// data sets
				return {
					from: vi.fn().mockReturnThis(),
					where: dataSetWhere,
					orderBy: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) => Promise.resolve([]).then(r)
				} as never;
			}
		});

		const createdRun = {
			id: 99,
			projectId: 1,
			name: 'Run from Plan',
			environment: 'QA',
			testPlanId: 1,
			createdBy: 'user-1'
		};
		let insertCallCount = 0;
		mockDb.transaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => {
			const tx = {
				insert: vi.fn().mockImplementation(() => {
					insertCallCount++;
					if (insertCallCount === 1) return chainableResult([createdRun]);
					return chainableResult([{ id: 1 }, { id: 2 }]);
				}),
				update: vi.fn(),
				delete: vi.fn(),
				select: vi.fn()
			};
			return fn(tx);
		});

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run from Plan', environment: 'QA' },
			user: testUser
		});
		const response = await POST(event);
		const data = await response.json();

		expect(response.status).toBe(201);
		expect(data.runId).toBe(99);
		expect(dataSetWhere).toHaveBeenCalledWith(['inArray', 'test_case_id', [10, 11]]);
	});

	it('should return 500 when run insert affects no row', async () => {
		let selectCall = 0;
		mockDb.select.mockImplementation(() => {
			selectCall++;
			if (selectCall === 1) {
				return {
					from: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					orderBy: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) => Promise.resolve([{ testCaseId: 10 }]).then(r)
				} as never;
			}
			if (selectCall === 2) {
				return {
					from: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) =>
						Promise.resolve([{ id: 10, latestVersionId: 100 }]).then(r)
				} as never;
			}
			return {
				from: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				orderBy: vi.fn().mockReturnThis(),
				then: (r: (v: unknown) => void) => Promise.resolve([]).then(r)
			} as never;
		});
		mockDb.transaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) =>
			fn({ insert: vi.fn().mockReturnValue(chainableResult([])) })
		);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run from Plan', environment: 'QA' },
			user: testUser
		});

		await expect(POST(event)).rejects.toMatchObject({ status: 500 });
	});

	it('should return 500 when execution insert creates fewer rows than requested', async () => {
		let selectCall = 0;
		mockDb.select.mockImplementation(() => {
			selectCall++;
			if (selectCall === 1) {
				return {
					from: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					orderBy: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) =>
						Promise.resolve([{ testCaseId: 10 }, { testCaseId: 11 }]).then(r)
				} as never;
			}
			if (selectCall === 2) {
				return {
					from: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) =>
						Promise.resolve([
							{ id: 10, latestVersionId: 100 },
							{ id: 11, latestVersionId: 101 }
						]).then(r)
				} as never;
			}
			return {
				from: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				orderBy: vi.fn().mockReturnThis(),
				then: (r: (v: unknown) => void) => Promise.resolve([]).then(r)
			} as never;
		});
		let insertCallCount = 0;
		mockDb.transaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) =>
			fn({
				insert: vi.fn().mockImplementation(() => {
					insertCallCount++;
					if (insertCallCount === 1) return chainableResult([{ id: 99 }]);
					return chainableResult([{ id: 1 }]);
				})
			})
		);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run from Plan', environment: 'QA' },
			user: testUser
		});

		await expect(POST(event)).rejects.toMatchObject({ status: 500 });
	});

	it('should reject when plan test cases have no versions before creating a run', async () => {
		let selectCall = 0;
		mockDb.select.mockImplementation(() => {
			selectCall++;
			if (selectCall === 1) {
				return {
					from: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					orderBy: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) => Promise.resolve([{ testCaseId: 10 }]).then(r)
				} as never;
			}
			return {
				from: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				then: (r: (v: unknown) => void) =>
					Promise.resolve([{ id: 10, latestVersionId: null }]).then(r)
			} as never;
		});

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run from Plan', environment: 'QA' },
			user: testUser
		});

		await expect(POST(event)).rejects.toMatchObject({ status: 400 });
		expect(mockDb.transaction).not.toHaveBeenCalled();
	});

	it('should reject when plan items do not resolve to project test cases', async () => {
		let selectCall = 0;
		mockDb.select.mockImplementation(() => {
			selectCall++;
			if (selectCall === 1) {
				return {
					from: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					orderBy: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) => Promise.resolve([{ testCaseId: 999 }]).then(r)
				} as never;
			}
			return {
				from: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				then: (r: (v: unknown) => void) => Promise.resolve([]).then(r)
			} as never;
		});

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run', environment: 'QA' },
			user: testUser
		});

		await expect(POST(event)).rejects.toThrow();
		expect(mockDb.transaction).not.toHaveBeenCalled();
	});

	it('should return 404 when plan not found', async () => {
		vi.mocked(
			(mockDb.query as Record<string, { findFirst: ReturnType<typeof vi.fn> }>).testPlan.findFirst
		).mockResolvedValue(null);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run', environment: 'QA' },
			user: testUser
		});
		await expect(POST(event)).rejects.toThrow();
	});

	it('should return 400 when name is missing', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { environment: 'QA' },
			user: testUser
		});
		const response = await POST(event);

		expect(response.status).toBe(400);
		const data = await response.json();
		expect(data.error).toBe('Invalid input');
	});

	it('should return 400 when environment is missing', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run' },
			user: testUser
		});
		const response = await POST(event);

		expect(response.status).toBe(400);
		const data = await response.json();
		expect(data.error).toBe('Invalid input');
	});

	it('should reject non-object JSON before loading plan items', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: ['not', 'an', 'object'],
			user: testUser
		});

		await expect(POST(event)).rejects.toMatchObject({ status: 400 });
		expect(mockDb.select).not.toHaveBeenCalled();
		expect(mockDb.transaction).not.toHaveBeenCalled();
	});

	it('should reject blank name and environment values', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: '   ', environment: '   ' },
			user: testUser
		});
		const response = await POST(event);

		expect(response.status).toBe(400);
		expect(mockDb.select).not.toHaveBeenCalled();
	});

	it('should reject unknown fields before loading plan items', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run', environment: 'QA', testCaseIds: [10] },
			user: testUser
		});
		const response = await POST(event);

		expect(response.status).toBe(400);
		const data = await response.json();
		expect(data.error).toBe('Invalid input');
		expect(mockDb.select).not.toHaveBeenCalled();
		expect(mockDb.transaction).not.toHaveBeenCalled();
	});

	it('should reject environment values longer than 30 characters', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run', environment: 'x'.repeat(31) },
			user: testUser
		});
		const response = await POST(event);

		expect(response.status).toBe(400);
		expect(mockDb.select).not.toHaveBeenCalled();
	});

	it('should return 400 when plan has no test cases', async () => {
		// Return empty plan items
		mockSelectResult(mockDb, []);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run', environment: 'QA' },
			user: testUser
		});
		await expect(POST(event)).rejects.toThrow();
	});

	it('should return 401 when unauthenticated', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run', environment: 'QA' },
			user: null
		});
		await expect(POST(event)).rejects.toThrow();
	});

	it('should return 403 for VIEWER role', async () => {
		vi.mocked(authUtils.requireProjectRole).mockRejectedValue(
			Object.assign(new Error(), { status: 403, body: { message: 'Forbidden' } })
		);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { name: 'Run', environment: 'QA' },
			user: testUser
		});
		await expect(POST(event)).rejects.toThrow();
	});
});
