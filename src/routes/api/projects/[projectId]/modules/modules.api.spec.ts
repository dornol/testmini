import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	createMockDb,
	mockInsertReturning,
	mockSelectResult
} from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	module: {
		id: 'id',
		projectId: 'project_id',
		name: 'name',
		parentModuleId: 'parent_module_id',
		description: 'description',
		sortOrder: 'sort_order',
		createdBy: 'created_by',
		createdAt: 'created_at'
	},
	moduleTestCase: { id: 'id', moduleId: 'module_id', testCaseId: 'test_case_id' }
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args),
	sql: Object.assign(
		(strings: TemplateStringsArray, ...values: unknown[]) => ({
			as: () => ({ sql: strings, values })
		}),
		{ raw: (s: string) => s }
	)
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

const { GET, POST } = await import('./+server');

describe('/api/projects/[projectId]/modules', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('GET', () => {
		it('should return modules list with test case counts', async () => {
			mockSelectResult(mockDb, [
				{ id: 1, name: 'Auth', parentModuleId: null, testCaseCount: 5 },
				{ id: 2, name: 'Login', parentModuleId: 1, testCaseCount: 3 }
			]);

			const event = createMockEvent({
				params: { projectId: '1' },
				user: testUser
			});
			const response = await GET(event);
			const data = await response.json();

			expect(response.status).toBe(200);
			expect(data).toHaveLength(2);
		});
	});

	describe('POST', () => {
		it('should create a new module', async () => {
			const created = { id: 1, name: 'Auth', parentModuleId: null };
			mockInsertReturning(mockDb, [created]);

			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: { name: 'Auth' },
				user: testUser
			});
			const response = await POST(event);
			const data = await response.json();

			expect(response.status).toBe(201);
			expect(data.name).toBe('Auth');
		});

		it('should create module with parent', async () => {
			const created = { id: 2, name: 'Login', parentModuleId: 1 };
			mockInsertReturning(mockDb, [created]);
			mockDb.query.module.findFirst.mockResolvedValue({ id: 1 });

			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: { name: 'Login', parentModuleId: 1 },
				user: testUser
			});
			const response = await POST(event);
			const data = await response.json();

			expect(response.status).toBe(201);
			expect(data.parentModuleId).toBe(1);
		});

		it('should reject parent module outside the project', async () => {
			mockDb.query.module.findFirst.mockResolvedValue(null);

			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: { name: 'Login', parentModuleId: 999 },
				user: testUser
			});
			const response = await POST(event);
			const data = await response.json();

			expect(response.status).toBe(400);
			expect(data.error).toContain('Parent module not found');
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should trim name and blank description before creating', async () => {
			const created = { id: 3, name: 'Billing', parentModuleId: null, description: null };
			const insertChain = mockInsertReturning(mockDb, [created]);

			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: { name: '  Billing  ', description: '   ' },
				user: testUser
			});
			const response = await POST(event);

			expect(response.status).toBe(201);
			expect(insertChain.values).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Billing', description: null })
			);
		});

		it('should return 500 when module insert returns no row', async () => {
			mockInsertReturning(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: { name: 'Auth' },
				user: testUser
			});

			await expect(POST(event)).rejects.toMatchObject({ status: 500 });
		});

		it('should return 400 for missing name', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: {},
				user: testUser
			});
			const response = await POST(event);
			expect(response.status).toBe(400);
		});

		it('should reject non-object JSON before creating', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: ['not', 'an', 'object'],
				user: testUser
			});

			await expect(POST(event)).rejects.toMatchObject({ status: 400 });
			expect(mockDb.query.module.findFirst).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 400 for empty name', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: { name: '' },
				user: testUser
			});
			const response = await POST(event);
			expect(response.status).toBe(400);
		});

		it('should return 400 for whitespace-only name', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: { name: '   ' },
				user: testUser
			});
			const response = await POST(event);

			expect(response.status).toBe(400);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 400 for unsafe parent module ID', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: { name: 'Login', parentModuleId: Number.MAX_SAFE_INTEGER + 1 },
				user: testUser
			});
			const response = await POST(event);

			expect(response.status).toBe(400);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 400 for unknown fields before writing', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: { name: 'Login', externalId: 'mod-1' },
				user: testUser
			});
			const response = await POST(event);

			expect(response.status).toBe(400);
			expect(mockDb.query.module.findFirst).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 401 for unauthenticated', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: { projectId: '1' },
				body: { name: 'Auth' },
				user: null
			});
			await expect(POST(event)).rejects.toThrow();
		});
	});
});
