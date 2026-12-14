import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	sharedDataSet: { id: 'id', projectId: 'project_id', parameters: 'parameters', rows: 'rows' },
	testCase: { id: 'id', projectId: 'project_id' },
	testCaseParameter: {
		id: 'id',
		testCaseId: 'test_case_id',
		name: 'name',
		orderIndex: 'order_index'
	},
	testCaseDataSet: {
		id: 'id',
		testCaseId: 'test_case_id',
		name: 'name',
		values: 'values',
		orderIndex: 'order_index'
	}
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args),
	asc: vi.fn((a: unknown) => ['asc', a])
}));
vi.mock('#lib/server/auth-utils.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/auth-utils.ts')>(
		'#lib/server/auth-utils.ts'
	);
	return {
		...actual,
		requireProjectRole: vi.fn().mockResolvedValue({ role: 'QA' }),
		requireProjectAccess: vi.fn().mockResolvedValue({ role: 'QA' })
	};
});

const { POST } = await import('./+server');

const PARAMS = { projectId: '1', datasetId: '5' };

const sampleSharedDataSet = {
	id: 5,
	projectId: 1,
	name: 'Login Credentials',
	parameters: ['username', 'password'],
	rows: [
		{ username: 'admin', password: 'admin123' },
		{ username: 'user', password: 'user123' }
	]
};

describe('/api/projects/[projectId]/shared-datasets/[datasetId]/link', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockDb.query.sharedDataSet = { findFirst: vi.fn() };
		mockDb.query.testCase = { findFirst: vi.fn() };
	});

	it('should return 401 when not authenticated', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { testCaseId: 10 },
			user: null
		});
		await expect(POST(event)).rejects.toThrow();
	});

	it('should return 404 when shared dataset not found', async () => {
		(mockDb.query.sharedDataSet.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { testCaseId: 10 },
			user: testUser
		});
		const response = await POST(event);
		expect(response.status).toBe(404);
	});

	it('should return 400 when testCaseId is missing', async () => {
		(mockDb.query.sharedDataSet.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(
			sampleSharedDataSet
		);
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: {},
			user: testUser
		});
		const response = await POST(event);
		expect(response.status).toBe(400);
		const data = await response.json();
		expect(data.error).toContain('testCaseId is required');
	});

	it('should return 400 when body is not an object', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: null,
			user: testUser
		});

		const response = await POST(event);

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('Invalid request body');
		expect(mockDb.query.sharedDataSet.findFirst).not.toHaveBeenCalled();
		expect(mockDb.query.testCase.findFirst).not.toHaveBeenCalled();
		expect(mockDb.insert).not.toHaveBeenCalled();
	});

	it('should return 400 when body has unknown fields', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { testCaseId: 10, mode: 'append' },
			user: testUser
		});

		const response = await POST(event);

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('Invalid shared data set field');
		expect(mockDb.query.sharedDataSet.findFirst).not.toHaveBeenCalled();
		expect(mockDb.query.testCase.findFirst).not.toHaveBeenCalled();
		expect(mockDb.insert).not.toHaveBeenCalled();
	});

	it('should return 400 when testCaseId is invalid', async () => {
		const cases = [
			'abc',
			0,
			-1,
			1.5,
			Number.MAX_SAFE_INTEGER + 1,
			'+1',
			'01',
			'1.5',
			'1e3',
			' 1',
			'1 ',
			{}
		];

		for (const testCaseId of cases) {
			vi.clearAllMocks();

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { testCaseId },
				user: testUser
			});

			const response = await POST(event);

			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('testCaseId must be a positive integer');
			expect(mockDb.query.sharedDataSet.findFirst).not.toHaveBeenCalled();
			expect(mockDb.query.testCase.findFirst).not.toHaveBeenCalled();
			expect(mockDb.select).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		}
	});

	it('should return 404 when test case not found', async () => {
		(mockDb.query.sharedDataSet.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(
			sampleSharedDataSet
		);
		(mockDb.query.testCase.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { testCaseId: 999 },
			user: testUser
		});
		const response = await POST(event);
		expect(response.status).toBe(404);
	});

	it('should return 400 when stored dataset parameters are invalid', async () => {
		(mockDb.query.sharedDataSet.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
			...sampleSharedDataSet,
			parameters: ['username', 123]
		});
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { testCaseId: 10 },
			user: testUser
		});

		const response = await POST(event);

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('parameters is invalid');
	});

	it('should return 400 when stored dataset rows are invalid', async () => {
		(mockDb.query.sharedDataSet.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
			...sampleSharedDataSet,
			rows: [{ username: 123 }]
		});
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { testCaseId: 10 },
			user: testUser
		});

		const response = await POST(event);

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('values must be strings');
	});

	it('should return 400 when stored dataset rows contain unknown parameters', async () => {
		(mockDb.query.sharedDataSet.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
			...sampleSharedDataSet,
			rows: [{ username: 'admin', password: 'admin123', role: 'owner' }]
		});
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { testCaseId: 10 },
			user: testUser
		});

		const response = await POST(event);

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('unknown parameter');
		expect(mockDb.query.testCase.findFirst).not.toHaveBeenCalled();
	});

	it('should link shared dataset to test case and return linked count', async () => {
		(mockDb.query.sharedDataSet.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(
			sampleSharedDataSet
		);
		(mockDb.query.testCase.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 10,
			projectId: 1
		});

		// Mock select for existing parameters (none) and existing datasets (none)
		mockDb.select.mockImplementation(() => {
			const chain = {
				from: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				orderBy: vi.fn().mockReturnThis(),
				then: (r: (v: unknown) => void) => Promise.resolve([]).then(r)
			};
			return chain as never;
		});
		const paramValues = vi.fn().mockResolvedValue([]);
		const dataSetReturning = vi.fn().mockResolvedValue([{ id: 1 }, { id: 2 }]);
		const dataSetValues = vi.fn().mockReturnValue({ returning: dataSetReturning });
		const txInsert = vi
			.fn()
			.mockReturnValueOnce({ values: paramValues })
			.mockReturnValueOnce({ values: paramValues })
			.mockReturnValueOnce({ values: dataSetValues });
		mockDb.transaction.mockImplementationOnce(async (fn) => fn({ insert: txInsert }));

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { testCaseId: 10 },
			user: testUser
		});
		const response = await POST(event);
		const data = await response.json();

		expect(response.status).toBe(200);
		expect(data.linked).toBe(2);
		expect(mockDb.transaction).toHaveBeenCalledTimes(1);
		expect(dataSetReturning).toHaveBeenCalledWith({ id: 'id' });
		expect(mockDb.insert).not.toHaveBeenCalled();
	});

	it('should return 500 when linked data set insert creates fewer rows than requested', async () => {
		(mockDb.query.sharedDataSet.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(
			sampleSharedDataSet
		);
		(mockDb.query.testCase.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 10,
			projectId: 1
		});
		mockDb.select.mockImplementation(() => {
			const chain = {
				from: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				orderBy: vi.fn().mockReturnThis(),
				then: (r: (v: unknown) => void) => Promise.resolve([]).then(r)
			};
			return chain as never;
		});
		const paramValues = vi.fn().mockResolvedValue([]);
		const dataSetValues = vi.fn().mockReturnValue({
			returning: vi.fn().mockResolvedValue([{ id: 1 }])
		});
		const txInsert = vi
			.fn()
			.mockReturnValueOnce({ values: paramValues })
			.mockReturnValueOnce({ values: paramValues })
			.mockReturnValueOnce({ values: dataSetValues });
		mockDb.transaction.mockImplementationOnce(async (fn) => fn({ insert: txInsert }));

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { testCaseId: 10 },
			user: testUser
		});

		await expect(POST(event)).rejects.toMatchObject({ status: 500 });
	});

	it('should handle shared dataset with no rows', async () => {
		const emptyDs = { ...sampleSharedDataSet, rows: [] };
		(mockDb.query.sharedDataSet.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(emptyDs);
		(mockDb.query.testCase.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 10,
			projectId: 1
		});

		mockDb.select.mockImplementation(() => {
			const chain = {
				from: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				orderBy: vi.fn().mockReturnThis(),
				then: (r: (v: unknown) => void) => Promise.resolve([]).then(r)
			};
			return chain as never;
		});

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			body: { testCaseId: 10 },
			user: testUser
		});
		const response = await POST(event);
		const data = await response.json();

		expect(response.status).toBe(200);
		expect(data.linked).toBe(0);
		expect(mockDb.transaction).toHaveBeenCalledTimes(1);
		expect(mockDb.insert).not.toHaveBeenCalled();
	});
});
