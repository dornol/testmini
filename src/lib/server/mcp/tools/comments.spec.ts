import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	createMockDb,
	mockSelectResult,
	mockDeleteReturning,
	mockInsertReturning,
	mockUpdateReturning
} from '#lib/server/test-helpers/mock-db.ts';
import {
	sampleProject,
	sampleTestCase,
	sampleTestRun,
	sampleExecution
} from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	project: { id: 'id', createdBy: 'created_by' },
	testCase: { id: 'id', projectId: 'project_id' },
	testRun: { id: 'id', projectId: 'project_id' },
	testExecution: { id: 'id', testRunId: 'test_run_id' },
	testCaseComment: {
		id: 'id',
		testCaseId: 'test_case_id',
		userId: 'user_id',
		content: 'content',
		parentId: 'parent_id',
		createdAt: 'created_at'
	},
	executionComment: {
		id: 'id',
		testExecutionId: 'test_execution_id',
		userId: 'user_id',
		content: 'content',
		parentId: 'parent_id',
		createdAt: 'created_at'
	}
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args),
	desc: vi.fn((a: unknown) => a),
	sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }))
}));

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const { registerCommentTools } = await import('./comments');
const { testExecution, testRun } = await import('#lib/server/db/schema.ts');

const PROJECT_ID = 1;

type ContentArray = Array<{ type: string; text: string }>;
function parseResult(result: unknown) {
	const toolResult = result as { content?: unknown };
	return JSON.parse(((result as { content?: unknown }).content as ContentArray)[0].text);
}

async function createClient() {
	const server = new McpServer({ name: 'test', version: '1.0.0' });
	registerCommentTools(server, PROJECT_ID);
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	const client = new Client({ name: 'test-client', version: '1.0.0' });
	await client.connect(clientTransport);
	return { client, close: () => clientTransport.close() };
}

describe('MCP comment tools', () => {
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

	// ── add-test-case-comment ────────────────────────────

	describe('add-test-case-comment', () => {
		it('should add a comment to a test case', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(sampleTestCase);
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			const insertChain = mockInsertReturning(mockDb, [
				{
					id: 1,
					testCaseId: 10,
					userId: 'user-1',
					content: 'Looks good',
					parentId: null,
					createdAt: '2025-01-01'
				}
			]);

			const result = await client.callTool({
				name: 'add-test-case-comment',
				arguments: { testCaseId: 10, content: ' Looks good ' }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.content).toBe('Looks good');
			expect(parsed.userId).toBe('user-1');
			expect(insertChain.values).toHaveBeenCalledWith(
				expect.objectContaining({ content: 'Looks good' })
			);
		});

		it('should reject blank content before looking up the test case', async () => {
			const result = await client.callTool({
				name: 'add-test-case-comment',
				arguments: { testCaseId: 10, content: '   ' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Content is required'
			);
			expect(mockDb.query.testCase.findFirst).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return error when test case not found', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'add-test-case-comment',
				arguments: { testCaseId: 999, content: 'Comment' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Test case not found'
			);
		});

		it('should return error when project not found', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(sampleTestCase);
			mockDb.query.project.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'add-test-case-comment',
				arguments: { testCaseId: 10, content: 'Comment' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Project not found'
			);
		});

		it('should return error when comment insert returns no row', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(sampleTestCase);
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			mockInsertReturning(mockDb, []);

			const result = await client.callTool({
				name: 'add-test-case-comment',
				arguments: { testCaseId: 10, content: 'Comment' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Failed to create test case comment'
			);
		});
	});

	// ── list-test-case-comments ──────────────────────────

	describe('list-test-case-comments', () => {
		it('should list comments for a test case', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(sampleTestCase);
			mockSelectResult(mockDb, [
				{
					id: 1,
					content: 'First comment',
					userId: 'user-1',
					parentId: null,
					createdAt: '2025-01-01'
				},
				{ id: 2, content: 'Reply', userId: 'user-2', parentId: 1, createdAt: '2025-01-02' }
			]);

			const result = await client.callTool({
				name: 'list-test-case-comments',
				arguments: { testCaseId: 10 }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed).toHaveLength(2);
			expect(parsed[0].content).toBe('First comment');
			expect(parsed[1].parentId).toBe(1);
		});

		it('should return error when test case not found', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'list-test-case-comments',
				arguments: { testCaseId: 999 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Test case not found'
			);
		});
	});

	// ── update-test-case-comment ────────────────────────

	describe('update-test-case-comment', () => {
		it('should update a comment', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(sampleTestCase);
			const updateChain = mockUpdateReturning(mockDb, [
				{
					id: 1,
					testCaseId: 10,
					userId: 'user-1',
					content: 'Updated content',
					parentId: null,
					createdAt: '2025-01-01'
				}
			]);

			const result = await client.callTool({
				name: 'update-test-case-comment',
				arguments: { testCaseId: 10, commentId: 1, content: ' Updated content ' }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.content).toBe('Updated content');
			expect(updateChain.set).toHaveBeenCalledWith({ content: 'Updated content' });
			expect(updateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['test_case_id', 10],
					expect.objectContaining({ values: [10, 1] })
				])
			);
		});

		it('should reject blank update content before looking up the test case', async () => {
			const result = await client.callTool({
				name: 'update-test-case-comment',
				arguments: { testCaseId: 10, commentId: 1, content: '   ' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Content is required'
			);
			expect(mockDb.query.testCase.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return error when test case is not in the project', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'update-test-case-comment',
				arguments: { testCaseId: 999, commentId: 1, content: 'Updated content' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Test case not found'
			);
			expect(mockDb.update).not.toHaveBeenCalled();
		});
	});

	// ── delete-test-case-comment ────────────────────────

	describe('delete-test-case-comment', () => {
		it('should delete a comment', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(sampleTestCase);
			const deleteChain = mockDeleteReturning(mockDb, [{ id: 1 }]);

			const result = await client.callTool({
				name: 'delete-test-case-comment',
				arguments: { testCaseId: 10, commentId: 1 }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.success).toBe(true);
			expect(parsed.deletedId).toBe(1);
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['test_case_id', 10],
					expect.objectContaining({ values: [10, 1] })
				])
			);
		});

		it('should return error when delete does not remove a comment', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(sampleTestCase);
			mockDeleteReturning(mockDb, []);

			const result = await client.callTool({
				name: 'delete-test-case-comment',
				arguments: { testCaseId: 10, commentId: 1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Comment not found'
			);
		});

		it('should return error when test case is not in the project', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'delete-test-case-comment',
				arguments: { testCaseId: 999, commentId: 1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Test case not found'
			);
			expect(mockDb.delete).not.toHaveBeenCalled();
		});
	});

	// ── list-execution-comments ─────────────────────────

	describe('list-execution-comments', () => {
		it('should return comments array', async () => {
			mockDb.query.testRun.findFirst.mockResolvedValue(sampleTestRun);
			mockDb.query.testExecution.findFirst.mockResolvedValue(sampleExecution);
			const selectChain = mockSelectResult(mockDb, [
				{
					id: 5,
					testExecutionId: 200,
					userId: 'user-1',
					content: 'Execution comment',
					parentId: null,
					createdAt: '2025-01-01'
				}
			]);

			const result = await client.callTool({
				name: 'list-execution-comments',
				arguments: { runId: 50, executionId: 200 }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed).toHaveLength(1);
			expect(parsed[0].content).toBe('Execution comment');
			expect(selectChain.innerJoin).toHaveBeenCalledWith(testExecution, [
				'test_execution_id',
				'id'
			]);
			expect(selectChain.innerJoin).toHaveBeenCalledWith(testRun, ['test_run_id', 'id']);
			expect(selectChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['test_execution_id', 200],
					['test_run_id', 50],
					['project_id', PROJECT_ID]
				])
			);
		});

		it('should return error when run is not in the project', async () => {
			mockDb.query.testRun.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'list-execution-comments',
				arguments: { runId: 999, executionId: 200 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Test run not found'
			);
			expect(mockDb.select).not.toHaveBeenCalled();
		});

		it('should return error when execution does not belong to the run', async () => {
			mockDb.query.testRun.findFirst.mockResolvedValue(sampleTestRun);
			mockDb.query.testExecution.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'list-execution-comments',
				arguments: { runId: 50, executionId: 999 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Execution not found'
			);
			expect(mockDb.select).not.toHaveBeenCalled();
		});
	});

	// ── add-execution-comment ────────────────────────────

	describe('add-execution-comment', () => {
		it('should add a comment to an execution', async () => {
			mockDb.query.testRun.findFirst.mockResolvedValue(sampleTestRun);
			mockDb.query.testExecution.findFirst.mockResolvedValue(sampleExecution);
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			const insertChain = mockInsertReturning(mockDb, [
				{
					id: 5,
					testExecutionId: 200,
					userId: 'user-1',
					content: 'Failed on retry',
					parentId: null,
					createdAt: '2025-01-01'
				}
			]);

			const result = await client.callTool({
				name: 'add-execution-comment',
				arguments: { runId: 50, executionId: 200, content: ' Failed on retry ' }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.content).toBe('Failed on retry');
			expect(insertChain.values).toHaveBeenCalledWith(
				expect.objectContaining({ content: 'Failed on retry' })
			);
		});

		it('should reject blank execution comment before looking up the run', async () => {
			const result = await client.callTool({
				name: 'add-execution-comment',
				arguments: { runId: 50, executionId: 200, content: '   ' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Content is required'
			);
			expect(mockDb.query.testRun.findFirst).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return error when run not found', async () => {
			mockDb.query.testRun.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'add-execution-comment',
				arguments: { runId: 999, executionId: 200, content: 'Comment' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Test run not found'
			);
		});

		it('should return error when execution not found', async () => {
			mockDb.query.testRun.findFirst.mockResolvedValue(sampleTestRun);
			mockDb.query.testExecution.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'add-execution-comment',
				arguments: { runId: 50, executionId: 999, content: 'Comment' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Execution not found'
			);
		});

		it('should return error when execution comment insert returns no row', async () => {
			mockDb.query.testRun.findFirst.mockResolvedValue(sampleTestRun);
			mockDb.query.testExecution.findFirst.mockResolvedValue(sampleExecution);
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			mockInsertReturning(mockDb, []);

			const result = await client.callTool({
				name: 'add-execution-comment',
				arguments: { runId: 50, executionId: 200, content: 'Comment' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Failed to create execution comment'
			);
		});
	});
});
