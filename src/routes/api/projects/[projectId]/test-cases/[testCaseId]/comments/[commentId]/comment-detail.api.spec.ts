import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	createMockDb,
	mockDeleteReturning,
	mockUpdateReturning
} from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser, adminUser, sampleTestCase } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	testCase: { id: 'id', projectId: 'project_id' },
	testCaseComment: {
		id: 'id',
		testCaseId: 'test_case_id',
		userId: 'user_id',
		content: 'content',
		parentId: 'parent_id',
		createdAt: 'created_at',
		updatedAt: 'updated_at'
	},
	projectMember: { projectId: 'project_id', userId: 'user_id', role: 'role' }
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args),
	sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }))
}));
vi.mock('#lib/server/auth-utils.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/auth-utils.ts')>(
		'#lib/server/auth-utils.ts'
	);
	return {
		...actual,
		isGlobalAdmin: vi.fn().mockReturnValue(false)
	};
});

const { PATCH, DELETE } = await import('./+server');
const authUtils = await import('#lib/server/auth-utils.ts');

const PARAMS = { projectId: '1', testCaseId: '10', commentId: '1' };

const authorComment = {
	id: 1,
	testCaseId: 10,
	userId: testUser.id,
	content: 'Original comment',
	parentId: null,
	createdAt: new Date('2025-01-01'),
	updatedAt: new Date('2025-01-01')
};

const otherUserComment = {
	...authorComment,
	userId: 'other-user-id'
};

describe('/api/projects/[projectId]/test-cases/[testCaseId]/comments/[commentId]', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(authUtils.isGlobalAdmin).mockReturnValue(false);
		mockDb.query.project = { findFirst: vi.fn().mockResolvedValue({ id: 1 }) };
		mockDb.query.testCase = { findFirst: vi.fn().mockResolvedValue(sampleTestCase) };
		mockDb.query.testCaseComment = { findFirst: vi.fn().mockResolvedValue(authorComment) };
		mockDb.query.projectMember = { findFirst: vi.fn().mockResolvedValue({ role: 'QA' }) };
	});

	describe('PATCH', () => {
		it('should allow author to edit their own comment', async () => {
			const updated = { ...authorComment, content: 'Updated comment' };
			const updateChain = mockUpdateReturning(mockDb, [updated]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { content: 'Updated comment' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.content).toBe('Updated comment');
			expect(updateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['test_case_id', 10],
					expect.objectContaining({ values: [10, 1] })
				])
			);
		});

		it('should allow global admin to edit any comment', async () => {
			vi.mocked(authUtils.isGlobalAdmin).mockReturnValue(true);
			mockDb.query.testCaseComment.findFirst.mockResolvedValue(otherUserComment);

			const updated = { ...otherUserComment, content: 'Admin edit' };
			mockUpdateReturning(mockDb, [updated]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { content: 'Admin edit' },
				user: adminUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.content).toBe('Admin edit');
		});

		it('should return 403 when non-author tries to edit', async () => {
			mockDb.query.testCaseComment.findFirst.mockResolvedValue(otherUserComment);
			vi.mocked(authUtils.isGlobalAdmin).mockReturnValue(false);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { content: 'Unauthorized edit' },
				user: testUser
			});
			await expect(PATCH(event)).rejects.toThrow();
		});

		it('should return 400 when content is empty', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { content: '' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/content/i);
		});

		it('should return 400 when content is whitespace only', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { content: '   ' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/content/i);
		});

		it('should return 400 when request body is not an object', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: null,
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/request body/i);
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when request body has unknown fields', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { content: 'Updated comment', visibility: 'public' },
				user: testUser
			});
			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('Invalid comment field');
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { content: 'Updated comment' },
				user: null
			});
			await expect(PATCH(event)).rejects.toThrow();
		});

		it('should return 404 when comment not found', async () => {
			mockDb.query.testCaseComment.findFirst.mockResolvedValue(null);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { content: 'Updated comment' },
				user: testUser
			});
			await expect(PATCH(event)).rejects.toThrow();
		});

		it('should return 404 when comment disappears before update', async () => {
			mockUpdateReturning(mockDb, []);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				body: { content: 'Updated comment' },
				user: testUser
			});

			await expect(PATCH(event)).rejects.toMatchObject({ status: 404 });
		});
	});

	describe('DELETE', () => {
		it('should allow author to delete their own comment', async () => {
			const deleteChain = mockDeleteReturning(mockDb, [authorComment]);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
			});
			const response = await DELETE(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['test_case_id', 10],
					expect.objectContaining({ values: [10, 1] })
				])
			);
		});

		it('should allow PROJECT_ADMIN to delete any comment', async () => {
			mockDb.query.testCaseComment.findFirst.mockResolvedValue(otherUserComment);
			mockDb.query.projectMember.findFirst.mockResolvedValue({ role: 'PROJECT_ADMIN' });
			mockDeleteReturning(mockDb, [otherUserComment]);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
			});
			const response = await DELETE(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
		});

		it('should allow global admin to delete any comment', async () => {
			vi.mocked(authUtils.isGlobalAdmin).mockReturnValue(true);
			mockDb.query.testCaseComment.findFirst.mockResolvedValue(otherUserComment);
			mockDeleteReturning(mockDb, [otherUserComment]);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: adminUser
			});
			const response = await DELETE(event);
			const body = await response.json();

			expect(response.status).toBe(200);
			expect(body.success).toBe(true);
		});

		it('should return 403 for other users (non-author, non-admin)', async () => {
			mockDb.query.testCaseComment.findFirst.mockResolvedValue(otherUserComment);
			vi.mocked(authUtils.isGlobalAdmin).mockReturnValue(false);
			mockDb.query.projectMember.findFirst.mockResolvedValue({ role: 'QA' });

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
			});
			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should return 403 when user has no project membership', async () => {
			mockDb.query.testCaseComment.findFirst.mockResolvedValue(otherUserComment);
			vi.mocked(authUtils.isGlobalAdmin).mockReturnValue(false);
			mockDb.query.projectMember.findFirst.mockResolvedValue(null);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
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

		it('should return 404 when comment not found', async () => {
			mockDb.query.testCaseComment.findFirst.mockResolvedValue(null);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
			});
			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should return 404 when comment disappears before delete', async () => {
			mockDeleteReturning(mockDb, []);

			const event = createMockEvent({
				method: 'DELETE',
				params: PARAMS,
				user: testUser
			});

			await expect(DELETE(event)).rejects.toMatchObject({ status: 404 });
		});
	});
});
