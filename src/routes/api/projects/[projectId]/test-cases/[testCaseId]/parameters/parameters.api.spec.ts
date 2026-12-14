import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	createMockDb,
	mockSelectResult,
	mockInsertReturning
} from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	testCase: { id: 'id', projectId: 'project_id' },
	testCaseParameter: {
		id: 'id',
		testCaseId: 'test_case_id',
		name: 'name',
		orderIndex: 'order_index'
	}
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args),
	asc: vi.fn((a: unknown) => a)
}));
vi.mock('#lib/server/auth-utils.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/auth-utils.ts')>(
		'#lib/server/auth-utils.ts'
	);
	return {
		...actual,
		requireProjectAccess: vi.fn().mockResolvedValue({ role: 'QA' }),
		requireProjectRole: vi.fn().mockResolvedValue({ role: 'QA' })
	};
});

// Add testCaseParameter query mock
mockDb.query.testCaseParameter = { findFirst: vi.fn() } as never;

const { GET, POST } = await import('./+server');

const PARAMS = { projectId: '1', testCaseId: '10' };

describe('/api/projects/[projectId]/test-cases/[testCaseId]/parameters', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('GET', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({ params: PARAMS, user: null });
			await expect(GET(event)).rejects.toThrow();
		});

		it('should return 404 when test case not found', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(null);
			const event = createMockEvent({ params: PARAMS, user: testUser });
			await expect(GET(event)).rejects.toThrow();
		});

		it('should return parameters list', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
			mockSelectResult(mockDb, [
				{ id: 1, testCaseId: 10, name: 'username', orderIndex: 0 },
				{ id: 2, testCaseId: 10, name: 'password', orderIndex: 1 }
			]);

			const event = createMockEvent({ params: PARAMS, user: testUser });
			const response = await GET(event);
			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body).toHaveLength(2);
			expect(body[0].name).toBe('username');
		});
	});

	describe('POST', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { name: 'param1' },
				user: null
			});
			await expect(POST(event)).rejects.toThrow();
		});

		it('should return 404 when test case not found', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(null);
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { name: 'param1' },
				user: testUser
			});
			await expect(POST(event)).rejects.toThrow();
		});

		it('should return 400 when name is empty', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { name: '' },
				user: testUser
			});
			const response = await POST(event);
			expect(response.status).toBe(400);
		});

		it('should return 400 when request body is not an object', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: ['param1'],
				user: testUser
			});
			const response = await POST(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/request body/i);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 400 for unknown fields before creating parameter', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { name: 'param1', value: 'chrome' },
				user: testUser
			});
			const response = await POST(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('Invalid parameter field');
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 400 when name is not a string', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { name: 123 },
				user: testUser
			});
			const response = await POST(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/name/i);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 400 when name is too long', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { name: 'x'.repeat(201) },
				user: testUser
			});
			const response = await POST(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/200 characters/i);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 400 when name contains control characters before duplicate lookup', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { name: 'user\u0000name' },
				user: testUser
			});
			const response = await POST(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toBe('Parameter name must not contain control characters');
			expect(
				(mockDb.query.testCaseParameter as { findFirst: ReturnType<typeof vi.fn> }).findFirst
			).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 400 when parameter name already exists', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
			(
				mockDb.query.testCaseParameter as { findFirst: ReturnType<typeof vi.fn> }
			).findFirst.mockResolvedValue({
				id: 1,
				testCaseId: 10,
				name: 'username'
			});

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { name: 'username' },
				user: testUser
			});
			const response = await POST(event);
			expect(response.status).toBe(400);
		});

		it('should create parameter on success', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
			(
				mockDb.query.testCaseParameter as { findFirst: ReturnType<typeof vi.fn> }
			).findFirst.mockResolvedValue(null);

			// select for max order returns empty
			mockSelectResult(mockDb, []);

			const created = { id: 3, testCaseId: 10, name: 'email', orderIndex: 0 };
			mockInsertReturning(mockDb, [created]);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { name: 'email' },
				user: testUser
			});
			const response = await POST(event);
			expect(response.status).toBe(201);
			const body = await response.json();
			expect(body.name).toBe('email');
		});

		it('should return 500 when parameter insert returns no row', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
			(
				mockDb.query.testCaseParameter as { findFirst: ReturnType<typeof vi.fn> }
			).findFirst.mockResolvedValue(null);
			mockSelectResult(mockDb, []);
			mockInsertReturning(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				body: { name: 'email' },
				user: testUser
			});

			await expect(POST(event)).rejects.toMatchObject({ status: 500 });
		});
	});
});
