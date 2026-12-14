import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockDeleteReturning } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();
const mockDeleteFile = vi.fn();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	exploratorySession: {
		id: 'id',
		projectId: 'project_id'
	},
	sessionNote: {
		id: 'id',
		sessionId: 'session_id',
		screenshotPath: 'screenshot_path'
	}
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
		requireProjectAccess: vi.fn().mockResolvedValue({ role: 'QA' }),
		requireProjectRole: vi.fn().mockResolvedValue({ role: 'QA' })
	};
});
vi.mock('#lib/server/storage.ts', () => ({
	deleteFile: mockDeleteFile
}));

const { DELETE } = await import('./+server');

const PARAMS = { projectId: '1', sessionId: '10', noteId: '5' };

const sampleSession = {
	id: 10,
	projectId: 1,
	title: 'Explore login',
	status: 'ACTIVE'
};

const sampleNote = {
	id: 5,
	sessionId: 10,
	content: 'Found a bug',
	noteType: 'BUG',
	timestamp: 120,
	screenshotPath: null
};

const sampleNoteWithScreenshot = {
	...sampleNote,
	screenshotPath: 'exploratory/10/test-uuid_screenshot.png'
};

describe('/api/projects/[projectId]/exploratory-sessions/[sessionId]/notes/[noteId]', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockDb.query.exploratorySession = { findFirst: vi.fn() };
		mockDb.query.sessionNote = { findFirst: vi.fn() };
	});

	describe('DELETE', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: null });
			await expect(DELETE(event)).rejects.toThrow();
		});

		it('should return 400 for invalid noteId format', async () => {
			const event = createMockEvent({
				method: 'DELETE',
				params: { projectId: '1', sessionId: '10', noteId: 'abc' },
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

		it('should return 404 when note not found', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			mockDb.query.sessionNote.findFirst.mockResolvedValue(null);

			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: testUser });
			const response = await DELETE(event);
			expect(response.status).toBe(404);
			expect((await response.json()).error).toContain('Note not found');
		});

		it('should delete note successfully', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			mockDb.query.sessionNote.findFirst.mockResolvedValue(sampleNote);
			const deleteChain = mockDeleteReturning(mockDb, [{ id: sampleNote.id }]);

			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: testUser });
			const response = await DELETE(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.success).toBe(true);
			expect(mockDb.delete).toHaveBeenCalled();
			expect(mockDeleteFile).not.toHaveBeenCalled();
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 5],
					['session_id', 10],
					expect.objectContaining({ values: [10, 1] })
				])
			);
			expect(deleteChain.returning).toHaveBeenCalledWith({ id: 'id' });
		});

		it('should delete screenshot file when note has a screenshot', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			mockDb.query.sessionNote.findFirst.mockResolvedValue(sampleNoteWithScreenshot);
			mockDeleteReturning(mockDb, [{ id: sampleNote.id }]);

			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: testUser });
			const response = await DELETE(event);
			expect(response.status).toBe(200);

			const body = await response.json();
			expect(body.success).toBe(true);
			expect(mockDeleteFile).toHaveBeenCalledWith('exploratory/10/test-uuid_screenshot.png');
			expect(mockDb.delete).toHaveBeenCalled();
		});

		it('should return 404 without deleting file when note disappears before delete', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			mockDb.query.sessionNote.findFirst.mockResolvedValue(sampleNoteWithScreenshot);
			mockDeleteReturning(mockDb, []);

			const event = createMockEvent({ method: 'DELETE', params: PARAMS, user: testUser });
			const response = await DELETE(event);

			expect(response.status).toBe(404);
			expect((await response.json()).error).toContain('Note not found');
			expect(mockDeleteFile).not.toHaveBeenCalled();
		});
	});
});
