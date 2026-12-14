import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	createMockDb,
	mockDeleteReturning,
	mockSelectResult,
	mockUpdateReturning
} from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	exploratorySession: {
		id: 'id',
		projectId: 'project_id',
		title: 'title',
		charter: 'charter',
		status: 'status',
		startedAt: 'started_at',
		pausedDuration: 'paused_duration',
		completedAt: 'completed_at',
		environment: 'environment',
		tags: 'tags',
		summary: 'summary',
		createdBy: 'created_by',
		createdAt: 'created_at'
	},
	sessionNote: {
		id: 'id',
		sessionId: 'session_id',
		content: 'content',
		noteType: 'note_type',
		timestamp: 'timestamp',
		screenshotPath: 'screenshot_path'
	},
	user: {
		id: 'id',
		name: 'name',
		email: 'email'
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

const { GET, PATCH, DELETE } = await import('./+server');

const PARAMS = { projectId: '1', sessionId: '10' };

const sampleSession = {
	id: 10,
	projectId: 1,
	title: 'Explore login flow',
	charter: 'Test all login scenarios',
	status: 'ACTIVE',
	startedAt: new Date('2025-06-01T10:00:00Z'),
	pausedDuration: 0,
	completedAt: null,
	environment: 'Chrome / macOS',
	tags: ['auth'],
	summary: null,
	createdBy: 'user-1'
};

const sampleNotes = [
	{
		id: 1,
		sessionId: 10,
		content: 'Found a bug on login page',
		noteType: 'BUG',
		timestamp: 120,
		screenshotPath: null
	}
];

const sampleCreator = {
	id: 'user-1',
	name: 'Test User',
	email: 'test@example.com'
};

describe('/api/projects/[projectId]/exploratory-sessions/[sessionId]', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockDb.query.exploratorySession = { findFirst: vi.fn() };
		mockDb.query.user = { findFirst: vi.fn() };
	});

	describe('GET', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({ method: 'GET', params: PARAMS, user: null });
			await expect(GET(event)).rejects.toThrow();
		});

		it('should return 400 for invalid session ID format (non-numeric)', async () => {
			const event = createMockEvent({
				method: 'GET',
				params: { projectId: '1', sessionId: 'abc' },
				user: testUser
			});
			await expect(GET(event)).rejects.toThrow();
		});

		it('should return 404 when session not found', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(null);

			const event = createMockEvent({ method: 'GET', params: PARAMS, user: testUser });
			const response = await GET(event);
			expect(response.status).toBe(404);
			expect((await response.json()).error).toContain('Session not found');
		});

		it('should return session with notes', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			mockSelectResult(mockDb, sampleNotes);
			mockDb.query.user.findFirst.mockResolvedValue(sampleCreator);

			const event = createMockEvent({ method: 'GET', params: PARAMS, user: testUser });
			const response = await GET(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.title).toBe('Explore login flow');
			expect(body.notes).toHaveLength(1);
			expect(body.notes[0].noteType).toBe('BUG');
			expect(body.creator.name).toBe('Test User');
		});
	});

	describe('PATCH', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: null,
				body: { action: 'pause' }
			});
			await expect(PATCH(event)).rejects.toThrow();
		});

		it('should return 404 when session not found', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(null);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'pause' }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(404);
			expect((await response.json()).error).toContain('Session not found');
		});

		it('should pause an active session', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue({
				...sampleSession,
				status: 'ACTIVE'
			});
			const updatedSession = { ...sampleSession, status: 'PAUSED' };
			const updateChain = mockUpdateReturning(mockDb, [updatedSession]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'pause', pausedDuration: 0 }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.status).toBe('PAUSED');
			expect(updateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 10],
					['project_id', 1]
				])
			);
		});

		it('should return 404 when session disappears before update', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue({
				...sampleSession,
				status: 'ACTIVE'
			});
			mockUpdateReturning(mockDb, []);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'pause', pausedDuration: 0 }
			});

			const response = await PATCH(event);
			expect(response.status).toBe(404);
			expect((await response.json()).error).toContain('Session not found');
		});

		it('should reject pausing a non-active session', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue({
				...sampleSession,
				status: 'PAUSED'
			});

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'pause' }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('not active');
		});

		it('should resume a paused session', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue({
				...sampleSession,
				status: 'PAUSED'
			});
			const updatedSession = { ...sampleSession, status: 'ACTIVE' };
			mockUpdateReturning(mockDb, [updatedSession]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'resume', pausedDuration: 5000 }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.status).toBe('ACTIVE');
		});

		it('should reject resuming a non-paused session', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue({
				...sampleSession,
				status: 'ACTIVE'
			});

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'resume' }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('not paused');
		});

		it('should complete a session with summary', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue({
				...sampleSession,
				status: 'ACTIVE'
			});
			const updatedSession = {
				...sampleSession,
				status: 'COMPLETED',
				summary: 'Found 2 bugs',
				completedAt: new Date()
			};
			mockUpdateReturning(mockDb, [updatedSession]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'complete', summary: 'Found 2 bugs', pausedDuration: 1000 }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.status).toBe('COMPLETED');
			expect(body.summary).toBe('Found 2 bugs');
		});

		it('should reject completing an already completed session', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue({
				...sampleSession,
				status: 'COMPLETED'
			});

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'complete' }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('already completed');
		});

		it('should update title and charter', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			const updatedSession = {
				...sampleSession,
				title: 'Updated title',
				charter: 'Updated charter'
			};
			mockUpdateReturning(mockDb, [updatedSession]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: 'Updated title', charter: 'Updated charter' }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.title).toBe('Updated title');
			expect(body.charter).toBe('Updated charter');
		});

		it('should reject empty title', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: '   ' }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('Title cannot be empty');
		});

		it('should reject invalid action values', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'restart' }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('Invalid action');
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject non-string summary', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { summary: { text: 'bad' } }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('summary');
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject unknown request fields', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { title: 'Updated', owner: 'qa' }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('Invalid exploratory session field');
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should complete a paused session (PAUSED -> COMPLETED is valid)', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue({
				...sampleSession,
				status: 'PAUSED'
			});
			const updatedSession = {
				...sampleSession,
				status: 'COMPLETED',
				completedAt: new Date()
			};
			mockUpdateReturning(mockDb, [updatedSession]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'complete', pausedDuration: 5000 }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.status).toBe('COMPLETED');
		});

		it('should update environment and tags', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			const updatedSession = {
				...sampleSession,
				environment: 'Firefox / Linux',
				tags: ['performance', 'ui']
			};
			mockUpdateReturning(mockDb, [updatedSession]);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { environment: 'Firefox / Linux', tags: ['performance', 'ui'] }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.environment).toBe('Firefox / Linux');
			expect(body.tags).toEqual(['performance', 'ui']);
		});

		it('should reject negative pausedDuration', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue({
				...sampleSession,
				status: 'ACTIVE'
			});

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { action: 'pause', pausedDuration: -100 }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('pausedDuration');
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject invalid tags', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: { tags: ['valid', 123] }
			});
			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('tags[1]');
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject when no fields to update', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);

			const event = createMockEvent({
				method: 'PATCH',
				params: PARAMS,
				user: testUser,
				body: {}
			});
			const response = await PATCH(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('No fields to update');
		});
	});

	describe('DELETE', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: null });
			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should return 400 for invalid session ID format', async () => {
			const event = createMockEvent({
				method: 'DELETE',
				params: { projectId: '1', sessionId: 'not-a-number' },
				user: testUser
			});
			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should return 404 when session not found', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(null);

			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: testUser });
			const response = await DELETE(event);
			expect(response.status).toBe(404);
			expect((await response.json()).error).toContain('Session not found');
		});

		it('should delete session successfully', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			const deleteChain = mockDeleteReturning(mockDb, [{ id: sampleSession.id }]);

			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: testUser });
			const response = await DELETE(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.success).toBe(true);
			expect(mockDb.delete).toHaveBeenCalled();
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 10],
					['project_id', 1]
				])
			);
			expect(deleteChain.returning).toHaveBeenCalledWith({ id: 'id' });
		});

		it('should return 404 when session disappears before delete', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			mockDeleteReturning(mockDb, []);

			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: testUser });
			const response = await DELETE(event);

			expect(response.status).toBe(404);
			expect((await response.json()).error).toContain('Session not found');
		});
	});
});
