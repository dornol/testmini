import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	createMockDb,
	mockDeleteReturning,
	mockUpdateReturning
} from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser, adminUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	testCaseGroup: {
		id: 'id',
		name: 'name',
		projectId: 'project_id',
		sortOrder: 'sort_order',
		color: 'color',
		createdBy: 'created_by'
	}
}));
vi.mock('drizzle-orm', () => ({
	and: vi.fn((...args: unknown[]) => args),
	eq: vi.fn((a: unknown, b: unknown) => [a, b])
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

const { PATCH, DELETE } = await import('./+server');
const authUtils = await import('#lib/server/auth-utils.ts');

const PARAMS = { projectId: '1', groupId: '20' };

const sampleGroup = {
	id: 20,
	projectId: 1,
	name: 'Smoke Tests',
	color: '#ff0000',
	sortOrder: 1000,
	createdBy: 'user-1'
};

describe('/api/projects/[projectId]/test-case-groups/[groupId] — PATCH & DELETE', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'PROJECT_ADMIN' });
		mockDb.query.testCaseGroup = { findFirst: vi.fn() };
	});

	describe('PATCH', () => {
		it('should return 400 when request body is not an object', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: ['Regression Tests'],
				user: adminUser
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/request body/i);
			expect(mockDb.query.testCaseGroup.findFirst).not.toHaveBeenCalled();
		});

		it('should return 400 when no fields are provided', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: {},
				user: adminUser
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('No fields to update');
			expect(mockDb.query.testCaseGroup.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 for unknown fields before updating', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'Regression Tests', sortOrder: 2000 },
				user: adminUser
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('Invalid group field');
			expect(mockDb.query.testCaseGroup.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when name is not a string', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 123 },
				user: adminUser
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('Name must be a string');
			expect(mockDb.query.testCaseGroup.findFirst).not.toHaveBeenCalled();
		});

		it('should return 400 when name is too long', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'x'.repeat(121) },
				user: adminUser
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/120 characters/i);
			expect(mockDb.query.testCaseGroup.findFirst).not.toHaveBeenCalled();
		});

		it('should return 400 when color is not a string or null', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { color: 123 },
				user: adminUser
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/color must be a string or null/i);
			expect(mockDb.query.testCaseGroup.findFirst).not.toHaveBeenCalled();
		});

		it('should update group name', async () => {
			const updatedGroup = { ...sampleGroup, name: 'Regression Tests' };
			// First call: fetch group; second call (uniqueness check): no conflict.
			mockDb.query.testCaseGroup.findFirst
				.mockResolvedValueOnce(sampleGroup)
				.mockResolvedValueOnce(null);

			const updateChain = mockUpdateReturning(mockDb, [updatedGroup]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'Regression Tests' },
				user: adminUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.name).toBe('Regression Tests');
			expect(updateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 20],
					['project_id', 1]
				])
			);
			expect(updateChain.returning).toHaveBeenCalled();
		});

		it('should return 404 when group disappears before update', async () => {
			mockDb.query.testCaseGroup.findFirst
				.mockResolvedValueOnce(sampleGroup)
				.mockResolvedValueOnce(null);
			mockUpdateReturning(mockDb, []);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'Regression Tests' },
				user: adminUser
			});

			await expect(PATCH(event)).rejects.toThrow();
		});

		it('should update group color', async () => {
			const updatedGroup = { ...sampleGroup, color: '#00ff00' };
			mockDb.query.testCaseGroup.findFirst.mockResolvedValueOnce(sampleGroup);

			mockUpdateReturning(mockDb, [updatedGroup]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { color: '#00ff00' },
				user: adminUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.color).toBe('#00ff00');
		});

		it('should validate color format — reject non-hex string', async () => {
			mockDb.query.testCaseGroup.findFirst.mockResolvedValueOnce(sampleGroup);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { color: 'red' },
				user: adminUser
			});
			const response = await PATCH(event);

			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.error).toMatch(/HEX color/i);
		});

		it('should validate color format — reject hex without #', async () => {
			mockDb.query.testCaseGroup.findFirst.mockResolvedValueOnce(sampleGroup);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { color: 'ff0000' },
				user: adminUser
			});
			const response = await PATCH(event);

			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.error).toMatch(/HEX color/i);
		});

		it('should allow null color to clear it', async () => {
			const updatedGroup = { ...sampleGroup, color: null };
			mockDb.query.testCaseGroup.findFirst.mockResolvedValueOnce(sampleGroup);

			mockUpdateReturning(mockDb, [updatedGroup]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { color: null },
				user: adminUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.color).toBeNull();
		});

		it('should return 400 when name is empty', async () => {
			mockDb.query.testCaseGroup.findFirst.mockResolvedValueOnce(sampleGroup);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: '   ' },
				user: adminUser
			});
			const response = await PATCH(event);

			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.error).toContain('Name cannot be empty');
		});

		it('should return 409 when group name already exists', async () => {
			const conflicting = { ...sampleGroup, id: 999, name: 'Existing Group' };
			mockDb.query.testCaseGroup.findFirst
				.mockResolvedValueOnce(sampleGroup)
				.mockResolvedValueOnce(conflicting);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'Existing Group' },
				user: adminUser
			});
			const response = await PATCH(event);

			expect(response.status).toBe(409);
			const body = await response.json();
			expect(body.error).toContain('already exists');
		});

		it('should return 403 for non-admin roles', async () => {
			vi.mocked(authUtils.requireProjectRole).mockRejectedValue(
				Object.assign(new Error(), { status: 403, body: { message: 'Forbidden' } })
			);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'New Name' },
				user: testUser
			});
			await expect(PATCH(event)).rejects.toThrow();
		});

		it('should return 404 when group not found', async () => {
			mockDb.query.testCaseGroup.findFirst.mockResolvedValueOnce(null);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'New Name' },
				user: adminUser
			});
			await expect(PATCH(event)).rejects.toThrow();
		});
	});

	describe('DELETE', () => {
		it('should require PROJECT_ADMIN and delete group', async () => {
			mockDb.query.testCaseGroup.findFirst.mockResolvedValueOnce(sampleGroup);
			const deleteChain = mockDeleteReturning(mockDb, [{ id: sampleGroup.id }]);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: adminUser
			});
			const response = await DELETE(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 20],
					['project_id', 1]
				])
			);
			expect(deleteChain.returning).toHaveBeenCalledWith({ id: 'id' });
		});

		it('should return 404 when group disappears before delete', async () => {
			mockDb.query.testCaseGroup.findFirst.mockResolvedValueOnce(sampleGroup);
			mockDeleteReturning(mockDb, []);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: adminUser
			});

			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should return 403 for non-admin', async () => {
			vi.mocked(authUtils.requireProjectRole).mockRejectedValue(
				Object.assign(new Error(), { status: 403, body: { message: 'Forbidden' } })
			);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
			});
			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should return 404 when group not found', async () => {
			mockDb.query.testCaseGroup.findFirst.mockResolvedValueOnce(null);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: adminUser
			});
			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: null
			});
			await expect(DELETE(event)).rejects.toThrow();
		});
	});
});
