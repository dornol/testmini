import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockDeleteReturning } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	projectApiKey: {
		id: 'id',
		projectId: 'project_id',
		name: 'name',
		keyHash: 'key_hash',
		prefix: 'prefix',
		createdBy: 'created_by'
	}
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args)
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

const { DELETE } = await import('./+server');
const authUtils = await import('#lib/server/auth-utils.ts');

const PARAMS = { projectId: '1', keyId: '5' };

const sampleApiKey = {
	id: 5,
	projectId: 1,
	name: 'CI Key',
	keyHash: 'hashed',
	prefix: 'tmk_abcdef12',
	createdBy: 'user-1',
	createdAt: new Date('2025-01-01')
};

describe('/api/projects/[projectId]/api-keys/[keyId]', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'PROJECT_ADMIN' });
		mockDb.query.projectApiKey = { findFirst: vi.fn() };
	});

	describe('DELETE', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: null });
			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should return 404 when API key not found', async () => {
			mockDb.query.projectApiKey.findFirst.mockResolvedValue(undefined);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
			});

			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should delete API key successfully', async () => {
			mockDb.query.projectApiKey.findFirst.mockResolvedValue(sampleApiKey);
			const deleteChain = mockDeleteReturning(mockDb, [sampleApiKey]);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
			});

			const response = await DELETE(event);
			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.success).toBe(true);
			expect(mockDb.delete).toHaveBeenCalled();
			expect(deleteChain.where).toHaveBeenCalledWith(expect.arrayContaining([['project_id', 1]]));
		});

		it('should return 404 when API key disappears before delete', async () => {
			mockDb.query.projectApiKey.findFirst.mockResolvedValue(sampleApiKey);
			mockDeleteReturning(mockDb, []);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
			});

			await expect(DELETE(event)).rejects.toMatchObject({ status: 404 });
		});

		it('should reject non-PROJECT_ADMIN role', async () => {
			vi.mocked(authUtils.requireProjectRole).mockRejectedValue(new Error('Forbidden'));

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
			});

			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should reject invalid project ID', async () => {
			const event = createMockEvent({
				method: 'DELETE',
				params: { projectId: 'abc', keyId: '5' },
				user: testUser
			});

			await expect(DELETE(event)).rejects.toThrow();
		});
	});
});
