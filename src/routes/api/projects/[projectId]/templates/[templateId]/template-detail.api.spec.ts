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
	testCaseTemplate: {
		id: 'id',
		projectId: 'project_id',
		name: 'name',
		description: 'description',
		precondition: 'precondition',
		steps: 'steps',
		priority: 'priority',
		createdBy: 'created_by',
		createdAt: 'created_at',
		updatedAt: 'updated_at'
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
		requireProjectAccess: vi.fn().mockResolvedValue({ role: 'PROJECT_ADMIN' }),
		requireProjectRole: vi.fn().mockResolvedValue({ role: 'PROJECT_ADMIN' })
	};
});

const { GET, PATCH, DELETE } = await import('./+server');
const authUtils = await import('#lib/server/auth-utils.ts');

const PARAMS = { projectId: '1', templateId: '1' };

const sampleTemplate = {
	id: 1,
	projectId: 1,
	name: 'Login Template',
	description: 'Template for login tests',
	precondition: 'User exists',
	steps: [{ order: 1, action: 'Enter credentials', expected: 'Login success' }],
	priority: 'MEDIUM',
	createdBy: testUser.id,
	createdAt: new Date('2025-01-01'),
	updatedAt: new Date('2025-01-01')
};

describe('/api/projects/[projectId]/templates/[templateId]', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(authUtils.requireProjectAccess).mockResolvedValue({ role: 'PROJECT_ADMIN' });
		vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'PROJECT_ADMIN' });
		mockDb.query.testCaseTemplate = { findFirst: vi.fn().mockResolvedValue(sampleTemplate) };
	});

	describe('GET', () => {
		it('should return template when found', async () => {
			const event = createMockEvent({ params: PARAMS, user: testUser });
			const response = await GET(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.id).toBe(sampleTemplate.id);
			expect(body.name).toBe(sampleTemplate.name);
		});

		it('should return 404 when template not found', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(null);

			const event = createMockEvent({ params: PARAMS, user: testUser });
			await expect(GET(event)).rejects.toThrow();
		});

		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({ params: PARAMS, user: null });
			await expect(GET(event)).rejects.toThrow();
		});
	});

	describe('PATCH', () => {
		it('should update template fields', async () => {
			const updateChain = mockUpdateReturning(mockDb, [{ id: sampleTemplate.id }]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'Updated Template', priority: 'HIGH' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
			expect(updateChain.where).toHaveBeenCalledWith(expect.arrayContaining([['project_id', 1]]));
			expect(updateChain.returning).toHaveBeenCalledWith({ id: 'id' });
		});

		it('should return 404 when template disappears before update', async () => {
			mockUpdateReturning(mockDb, []);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'Updated Template' },
				user: testUser
			});

			await expect(PATCH(event)).rejects.toThrow();
		});

		it('should return 400 when no fields provided', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: {},
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('No fields to update');
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 for unknown fields before updating', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'Updated Template', owner: 'qa' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('Invalid template field');
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when name is empty string', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: '' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/name/i);
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when name contains control characters before updating', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'Updated\u0000Template' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toBe('Template name must not contain control characters');
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when request body is not an object', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: ['Updated Template'],
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/request body/i);
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when steps is not an array', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { steps: 'Open page' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/steps/i);
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when priority is not a string', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { priority: 1 },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/priority/i);
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when priority contains control characters before updating', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { priority: 'HIGH\u0000' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toBe('Priority must not contain control characters');
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should accept custom priority values', async () => {
			mockUpdateReturning(mockDb, [{ id: sampleTemplate.id }]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { priority: 'URGENT' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
		});

		it('should trim and number steps on update', async () => {
			const updateChain = mockUpdateReturning(mockDb, [{ id: sampleTemplate.id }]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: {
					steps: [
						{ action: ' Do it ', expected: ' Done ' },
						{ action: 'Verify', expected: 'OK' }
					]
				},
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
			expect(updateChain.set).toHaveBeenCalledWith({
				steps: [
					{ order: 1, action: 'Do it', expected: 'Done' },
					{ order: 2, action: 'Verify', expected: 'OK' }
				]
			});
			expect(updateChain.where).toHaveBeenCalledWith(expect.arrayContaining([['project_id', 1]]));
		});

		it('should return 403 when lacking required role', async () => {
			vi.mocked(authUtils.requireProjectRole).mockRejectedValue(
				Object.assign(new Error(), { status: 403, body: { message: 'Forbidden' } })
			);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'Updated Template' },
				user: testUser
			});
			await expect(PATCH(event)).rejects.toThrow();
		});

		it('should return 404 when template not found', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(null);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { name: 'Updated Template' },
				user: testUser
			});
			await expect(PATCH(event)).rejects.toThrow();
		});
	});

	describe('DELETE', () => {
		it('should delete template when PROJECT_ADMIN', async () => {
			const deleteChain = mockDeleteReturning(mockDb, [{ id: sampleTemplate.id }]);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: adminUser
			});
			const response = await DELETE(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
			expect(deleteChain.where).toHaveBeenCalledWith(expect.arrayContaining([['project_id', 1]]));
			expect(deleteChain.returning).toHaveBeenCalledWith({ id: 'id' });
		});

		it('should return 404 when template disappears before delete', async () => {
			mockDeleteReturning(mockDb, []);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: adminUser
			});

			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should require PROJECT_ADMIN role', async () => {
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

		it('should return 403 for non-admin roles', async () => {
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

		it('should return 404 when template not found', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(null);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: adminUser
			});
			await expect(DELETE(event)).rejects.toThrow();
		});
	});
});
