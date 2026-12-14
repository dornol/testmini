import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	createMockDb,
	mockSelectResult,
	mockInsertReturning,
	mockTransactionDeleteReturning
} from '#lib/server/test-helpers/mock-db.ts';
import { sampleProject } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	project: { id: 'id', createdBy: 'created_by' },
	exploratorySession: {
		id: 'id',
		projectId: 'project_id',
		title: 'title',
		charter: 'charter',
		environment: 'environment',
		status: 'status',
		summary: 'summary',
		tags: 'tags',
		createdBy: 'created_by',
		startedAt: 'started_at',
		createdAt: 'created_at',
		updatedAt: 'updated_at'
	},
	sessionNote: {
		id: 'id',
		sessionId: 'session_id',
		noteType: 'note_type',
		content: 'content',
		timestamp: 'timestamp',
		createdAt: 'created_at'
	}
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args),
	desc: vi.fn((a: unknown) => a),
	sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }))
}));
vi.mock('../helpers', async () => {
	const actual = (await vi.importActual('../helpers')) as Record<string, unknown>;
	return { ...actual };
});

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const { registerExploratoryTools } = await import('./exploratory');

const PROJECT_ID = 1;

type ContentArray = Array<{ type: string; text: string }>;
function parseResult(result: unknown) {
	const toolResult = result as { content?: unknown };
	return JSON.parse(((result as { content?: unknown }).content as ContentArray)[0].text);
}

async function createClient() {
	const server = new McpServer({ name: 'test', version: '1.0.0' });
	registerExploratoryTools(server, PROJECT_ID);
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	const client = new Client({ name: 'test-client', version: '1.0.0' });
	await client.connect(clientTransport);
	return { client, close: () => clientTransport.close() };
}

const sampleSession = {
	id: 1,
	projectId: 1,
	title: 'Explore login flow',
	charter: 'Test edge cases in login',
	environment: 'Chrome',
	status: 'ACTIVE',
	summary: null,
	tags: ['login', 'edge-cases'],
	createdBy: 'user-1',
	startedAt: new Date('2025-01-01'),
	createdAt: new Date('2025-01-01'),
	updatedAt: new Date('2025-01-01')
};

const sampleNote = {
	id: 1,
	sessionId: 1,
	noteType: 'NOTE',
	content: 'Found a weird behavior',
	timestamp: 120,
	createdAt: new Date('2025-01-01')
};

describe('MCP exploratory tools', () => {
	let client: Client;
	let close: () => Promise<void>;

	beforeEach(async () => {
		vi.clearAllMocks();
		const c = await createClient();
		client = c.client;
		close = c.close;
	});

	afterEach(async () => {
		await close();
	});

	// ── create-exploratory-session ───────────────────────

	describe('create-exploratory-session', () => {
		it('should create a session', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			const insertChain = mockInsertReturning(mockDb, [sampleSession]);

			const result = await client.callTool({
				name: 'create-exploratory-session',
				arguments: {
					title: '  Explore login flow  ',
					charter: '  Test edge cases in login  ',
					environment: '  Chrome  ',
					tags: [' login ', 'edge-cases']
				}
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.title).toBe('Explore login flow');
			expect(parsed.status).toBe('ACTIVE');
			expect(insertChain.values).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Explore login flow',
					charter: 'Test edge cases in login',
					environment: 'Chrome',
					tags: ['login', 'edge-cases']
				})
			);
		});

		it('should reject blank session titles before insert', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);

			const result = await client.callTool({
				name: 'create-exploratory-session',
				arguments: { title: '   ' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'Title is required'
			);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject invalid tags before insert', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);

			const result = await client.callTool({
				name: 'create-exploratory-session',
				arguments: { title: 'Explore login flow', tags: ['valid', '   '] }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'tags[1] cannot be empty'
			);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return error when session insert returns no row', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			mockInsertReturning(mockDb, []);

			const result = await client.callTool({
				name: 'create-exploratory-session',
				arguments: { title: 'Explore login flow' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Failed to create exploratory session'
			);
		});
	});

	// ── get-exploratory-session ──────────────────────────

	describe('get-exploratory-session', () => {
		it('should return session with notes', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			mockSelectResult(mockDb, [sampleNote]);

			const result = await client.callTool({
				name: 'get-exploratory-session',
				arguments: { sessionId: 1 }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.title).toBe('Explore login flow');
			expect(parsed.notes).toHaveLength(1);
			expect(parsed.notes[0].content).toBe('Found a weird behavior');
		});

		it('should return error when session not found', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'get-exploratory-session',
				arguments: { sessionId: 999 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Session not found'
			);
		});

		it('should reject invalid IDs before fetching', async () => {
			const result = await client.callTool({
				name: 'get-exploratory-session',
				arguments: { sessionId: -1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'Too small'
			);
			expect(mockDb.query.exploratorySession.findFirst).not.toHaveBeenCalled();
		});
	});

	// ── update-exploratory-session ───────────────────────

	describe('update-exploratory-session', () => {
		it('should update status to COMPLETED', async () => {
			mockDb.query.exploratorySession.findFirst
				.mockResolvedValueOnce(sampleSession)
				.mockResolvedValueOnce({ ...sampleSession, status: 'COMPLETED', summary: 'All done' });

			const result = await client.callTool({
				name: 'update-exploratory-session',
				arguments: { sessionId: 1, status: 'COMPLETED', summary: 'All done' }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.status).toBe('COMPLETED');
			expect(parsed.summary).toBe('All done');
			expect(mockDb._chains.update.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['project_id', PROJECT_ID]
				])
			);
		});

		it('should reject empty updates before writing', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);

			const result = await client.callTool({
				name: 'update-exploratory-session',
				arguments: { sessionId: 1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'No fields to update'
			);
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject invalid IDs before updating', async () => {
			const result = await client.callTool({
				name: 'update-exploratory-session',
				arguments: { sessionId: -1, status: 'COMPLETED' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'Too small'
			);
			expect(mockDb.query.exploratorySession.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});
	});

	// ── add-session-note ────────────────────────────────

	describe('add-session-note', () => {
		it('should add a note to session', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			const insertChain = mockInsertReturning(mockDb, [sampleNote]);

			const result = await client.callTool({
				name: 'add-session-note',
				arguments: { sessionId: 1, content: '  Found a weird behavior  ', noteType: 'NOTE' }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.content).toBe('Found a weird behavior');
			expect(parsed.noteType).toBe('NOTE');
			expect(insertChain.values).toHaveBeenCalledWith(
				expect.objectContaining({ content: 'Found a weird behavior' })
			);
		});

		it('should reject blank note content before insert', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);

			const result = await client.callTool({
				name: 'add-session-note',
				arguments: { sessionId: 1, content: '   ' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'Content is required'
			);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject invalid timestamps before lookup', async () => {
			const result = await client.callTool({
				name: 'add-session-note',
				arguments: { sessionId: 1, content: 'Note', timestamp: -1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'Too small'
			);
			expect(mockDb.query.exploratorySession.findFirst).not.toHaveBeenCalled();
		});

		it('should return error when note insert returns no row', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			mockInsertReturning(mockDb, []);

			const result = await client.callTool({
				name: 'add-session-note',
				arguments: { sessionId: 1, content: 'Found a weird behavior' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Failed to create session note'
			);
		});
	});

	// ── list-exploratory-sessions ───────────────────────

	describe('list-exploratory-sessions', () => {
		it('should return sessions', async () => {
			mockSelectResult(mockDb, [
				{
					id: 1,
					title: 'Explore login flow',
					charter: 'Test edge cases',
					environment: 'Chrome',
					status: 'ACTIVE',
					tags: ['login'],
					startedAt: new Date('2025-01-01')
				}
			]);

			const result = await client.callTool({
				name: 'list-exploratory-sessions',
				arguments: {}
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed).toHaveLength(1);
			expect(parsed[0].title).toBe('Explore login flow');
		});

		it('should reject invalid limits before querying', async () => {
			const result = await client.callTool({
				name: 'list-exploratory-sessions',
				arguments: { limit: 0 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'Too small'
			);
			expect(mockDb.select).not.toHaveBeenCalled();
		});
	});

	// ── delete-exploratory-session ──────────────────────

	describe('delete-exploratory-session', () => {
		it('should delete a session', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			const { deleteChain } = mockTransactionDeleteReturning(mockDb, [sampleSession]);

			const result = await client.callTool({
				name: 'delete-exploratory-session',
				arguments: { sessionId: 1 }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.success).toBe(true);
			expect(parsed.deletedId).toBe(1);
			expect(mockDb.transaction).toHaveBeenCalledTimes(1);
			expect(mockDb.delete).not.toHaveBeenCalled();
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['project_id', 1]
				])
			);
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([['session_id', 1], expect.objectContaining({ values: [1, 1] })])
			);
			expect(deleteChain.returning).toHaveBeenCalledTimes(1);
		});

		it('should return error when session not found', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'delete-exploratory-session',
				arguments: { sessionId: 999 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Session not found'
			);
			expect(mockDb.transaction).not.toHaveBeenCalled();
		});

		it('should return error when delete affects no session', async () => {
			mockDb.query.exploratorySession.findFirst.mockResolvedValue(sampleSession);
			mockTransactionDeleteReturning(mockDb, []);

			const result = await client.callTool({
				name: 'delete-exploratory-session',
				arguments: { sessionId: 1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Session not found'
			);
		});

		it('should reject invalid IDs before deleting', async () => {
			const result = await client.callTool({
				name: 'delete-exploratory-session',
				arguments: { sessionId: -1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'Too small'
			);
			expect(mockDb.query.exploratorySession.findFirst).not.toHaveBeenCalled();
			expect(mockDb.delete).not.toHaveBeenCalled();
		});
	});
});
