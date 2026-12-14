import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockSelectResult } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { adminUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	testCaseGroup: { id: 'id', projectId: 'project_id', sortOrder: 'sort_order' }
}));
vi.mock('drizzle-orm', () => ({
	and: vi.fn((...args: unknown[]) => args),
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	inArray: vi.fn((a: unknown, b: unknown) => ['inArray', a, b])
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

const { PUT } = await import('./+server');
const authUtils = await import('#lib/server/auth-utils.ts');

const PARAMS = { projectId: '1' };

describe('/api/projects/[projectId]/test-case-groups/reorder', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'PROJECT_ADMIN' });
	});

	describe('PUT', () => {
		it('should return 400 when body is not an object', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: null,
				user: adminUser
			});
			const response = await PUT(event);

			expect(response.status).toBe(400);
			const data = await response.json();
			expect(data.error).toContain('Invalid request body');
		});

		it('should return 400 when groups is not an array', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { groups: 'not-array' },
				user: adminUser
			});
			const response = await PUT(event);

			expect(response.status).toBe(400);
			const data = await response.json();
			expect(data.error).toContain('groups array is required');
		});

		it('should return 400 when group item is not an object', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: { groups: [123] },
				user: adminUser
			});
			const response = await PUT(event);

			expect(response.status).toBe(400);
			const data = await response.json();
			expect(data.error).toContain('groups 1 must be an object');
		});

		it('should return 400 for invalid group id', async () => {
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

			for (const id of cases) {
				vi.clearAllMocks();
				vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'PROJECT_ADMIN' });

				const event = createMockEvent({
					method: 'PUT',
					params: PARAMS,
					body: { groups: [{ id, sortOrder: 0 }] },
					user: adminUser
				});
				const response = await PUT(event);

				expect(response.status).toBe(400);
				const data = await response.json();
				expect(data.error).toContain('id must be a positive integer');
				expect(mockDb.select).not.toHaveBeenCalled();
				expect(mockDb.transaction).not.toHaveBeenCalled();
			}
		});

		it('should return 400 for invalid sortOrder', async () => {
			const cases = ['abc', -1, 1.5, Number.MAX_SAFE_INTEGER + 1];

			for (const sortOrder of cases) {
				vi.clearAllMocks();
				vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'PROJECT_ADMIN' });

				const event = createMockEvent({
					method: 'PUT',
					params: PARAMS,
					body: { groups: [{ id: 1, sortOrder }] },
					user: adminUser
				});
				const response = await PUT(event);

				expect(response.status).toBe(400);
				const data = await response.json();
				expect(data.error).toBe('sortOrder must be a non-negative integer');
				expect(mockDb.select).not.toHaveBeenCalled();
				expect(mockDb.transaction).not.toHaveBeenCalled();
			}
		});

		it('should return 400 for duplicate group ids', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: {
					groups: [
						{ id: 1, sortOrder: 0 },
						{ id: 1, sortOrder: 1 }
					]
				},
				user: adminUser
			});
			const response = await PUT(event);

			expect(response.status).toBe(400);
			const data = await response.json();
			expect(data.error).toContain('duplicate ids');
		});

		it('should return 400 when groups is too large', async () => {
			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: {
					groups: Array.from({ length: 1001 }, (_, i) => ({
						id: i + 1,
						sortOrder: i
					}))
				},
				user: adminUser
			});
			const response = await PUT(event);

			expect(response.status).toBe(400);
			const data = await response.json();
			expect(data.error).toContain('1000 items or less');
		});

		it('should return 400 when groups do not belong to project', async () => {
			// Return fewer groups than requested, simulating some not belonging to the project
			mockSelectResult(mockDb, [{ id: 1 }]);

			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: {
					groups: [
						{ id: 1, sortOrder: 0 },
						{ id: 999, sortOrder: 1 }
					]
				},
				user: adminUser
			});
			const response = await PUT(event);

			expect(response.status).toBe(400);
			const data = await response.json();
			expect(data.error).toBe('Some groups do not belong to this project');
		});

		it('should reorder groups for the current project', async () => {
			mockSelectResult(mockDb, [{ id: 1 }, { id: 2 }]);
			const updateChain = {
				set: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				returning: vi.fn().mockResolvedValue([{ id: 1 }])
			};
			const tx = {
				update: vi.fn().mockReturnValue(updateChain)
			};
			mockDb.transaction.mockImplementationOnce(async (fn) => fn(tx));

			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: {
					groups: [
						{ id: 1, sortOrder: 0 },
						{ id: 2, sortOrder: 1000 }
					]
				},
				user: adminUser
			});
			const response = await PUT(event);
			const data = await response.json();

			expect(response.status).toBe(200);
			expect(data.success).toBe(true);
			expect(tx.update).toHaveBeenCalledTimes(2);
			expect(updateChain.returning).toHaveBeenCalledWith({ id: 'id' });
		});

		it('should return 404 when a group disappears during reorder', async () => {
			mockSelectResult(mockDb, [{ id: 1 }]);
			const updateChain = {
				set: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				returning: vi.fn().mockResolvedValue([])
			};
			const tx = {
				update: vi.fn().mockReturnValue(updateChain)
			};
			mockDb.transaction.mockImplementationOnce(async (fn) => fn(tx));

			const event = createMockEvent({
				method: 'PUT',
				params: PARAMS,
				body: {
					groups: [{ id: 1, sortOrder: 0 }]
				},
				user: adminUser
			});

			await expect(PUT(event)).rejects.toMatchObject({ status: 404 });
			expect(updateChain.returning).toHaveBeenCalledWith({ id: 'id' });
		});
	});
});
