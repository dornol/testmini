import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	createMockDb,
	mockDeleteReturning,
	mockUpdateReturning
} from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	issueLink: {
		id: 'id',
		projectId: 'project_id',
		testCaseId: 'test_case_id',
		testExecutionId: 'test_execution_id',
		externalUrl: 'external_url',
		externalKey: 'external_key',
		title: 'title',
		status: 'status',
		provider: 'provider',
		createdAt: 'created_at'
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
		requireProjectAccess: vi.fn().mockResolvedValue({ role: 'QA' }),
		requireProjectRole: vi.fn().mockResolvedValue({ role: 'QA' })
	};
});

const { PATCH, DELETE } = await import('./+server');

const PARAMS = { projectId: '1', linkId: '1' };

const sampleLink = {
	id: 1,
	projectId: 1,
	testCaseId: 10,
	testExecutionId: null,
	externalUrl: 'https://company.atlassian.net/browse/PROJ-123',
	externalKey: 'PROJ-123',
	title: 'Login bug',
	status: null,
	provider: 'JIRA',
	createdBy: 'user-1',
	createdAt: new Date('2025-01-01')
};

describe('/api/projects/[projectId]/issue-links/[linkId]', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockDb.query.issueLink = { findFirst: vi.fn() };
		mockUpdateReturning(mockDb, [sampleLink]);
		mockDeleteReturning(mockDb, [{ id: sampleLink.id }]);
	});

	// ── PATCH ───────────────────────────────────────────
	describe('PATCH', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: null,
				body: { title: 'new' }
			});
			await expect(PATCH(event)).rejects.toThrow();
		});

		it('should return 404 when link not found', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValue(null);
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: 'new' }
			});

			await expect(PATCH(event)).rejects.toThrow();
		});

		it('should reject when no fields to update', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: {}
			});

			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('No fields to update');
			expect(mockDb.query.issueLink.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when request body is not an object', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: ['new']
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/request body/i);
			expect(mockDb.query.issueLink.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 for unknown fields before updating', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: 'new', externalUrl: 'https://example.com/issue/2' }
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('Invalid issue link field');
			expect(mockDb.query.issueLink.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when title is not a string or null', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: 123 }
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('title must be a string or null');
			expect(mockDb.query.issueLink.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when status is not a string or null', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { status: 123 }
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('status must be a string or null');
			expect(mockDb.query.issueLink.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 400 when title is too long', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: 'x'.repeat(501) }
			});

			const response = await PATCH(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toMatch(/500 characters/i);
			expect(mockDb.query.issueLink.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should update title', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValueOnce(sampleLink);
			mockUpdateReturning(mockDb, [{ ...sampleLink, title: 'Updated title' }]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: 'Updated title' }
			});

			const response = await PATCH(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.title).toBe('Updated title');
			expect(mockDb.update).toHaveBeenCalled();
			const updateChain = mockDb.update.mock.results[0]?.value as {
				where: ReturnType<typeof vi.fn>;
				returning: ReturnType<typeof vi.fn>;
			};
			expect(updateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['project_id', 1]
				])
			);
			expect(updateChain.returning).toHaveBeenCalled();
		});

		it('should trim title before update', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValueOnce(sampleLink);
			mockUpdateReturning(mockDb, [{ ...sampleLink, title: 'Updated title' }]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: '  Updated title  ' }
			});

			const response = await PATCH(event);

			expect(response.status).toBe(200);
			expect(mockDb.update().set).toHaveBeenCalledWith({ title: 'Updated title' });
		});

		it('should update status', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValueOnce(sampleLink);
			mockUpdateReturning(mockDb, [{ ...sampleLink, status: 'CLOSED' }]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { status: 'CLOSED' }
			});

			const response = await PATCH(event);
			expect(response.status).toBe(200);
			expect((await response.json()).status).toBe('CLOSED');
		});

		it('should update both title and status', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValueOnce(sampleLink);
			mockUpdateReturning(mockDb, [{ ...sampleLink, title: 'New', status: 'OPEN' }]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: 'New', status: 'OPEN' }
			});

			const response = await PATCH(event);
			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.title).toBe('New');
			expect(body.status).toBe('OPEN');
		});

		it('should set title to null when empty string', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValueOnce(sampleLink);
			mockUpdateReturning(mockDb, [{ ...sampleLink, title: null }]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: '   ' }
			});

			const response = await PATCH(event);
			expect(response.status).toBe(200);
		});

		it('should set status to null when null is provided', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValueOnce(sampleLink);
			mockUpdateReturning(mockDb, [{ ...sampleLink, status: null }]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { status: null }
			});

			const response = await PATCH(event);

			expect(response.status).toBe(200);
			expect(mockDb.update().set).toHaveBeenCalledWith({ status: null });
		});

		it('should return 404 when link disappears before update', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValueOnce(sampleLink);
			mockUpdateReturning(mockDb, []);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: 'Updated title' }
			});

			await expect(PATCH(event)).rejects.toThrow();
		});
	});

	// ── DELETE ───────────────────────────────────────────
	describe('DELETE', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: null });
			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should return 404 when link not found', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValue(null);
			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: testUser });

			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should delete link and return success', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: testUser });

			const response = await DELETE(event);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ success: true });
			expect(mockDb.delete).toHaveBeenCalled();
			const deleteChain = mockDb.delete.mock.results[0]?.value as {
				where: ReturnType<typeof vi.fn>;
				returning: ReturnType<typeof vi.fn>;
			};
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['project_id', 1]
				])
			);
			expect(deleteChain.returning).toHaveBeenCalledWith({ id: 'id' });
		});

		it('should return 404 when link disappears before delete', async () => {
			mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
			mockDeleteReturning(mockDb, []);
			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: testUser });

			await expect(DELETE(event)).rejects.toThrow();
		});
	});
});
