import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	createMockDb,
	mockDeleteReturning,
	mockSelectResult,
	mockInsertReturning,
	mockUpdateReturning
} from '#lib/server/test-helpers/mock-db.ts';
import { sampleProject } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	project: { id: 'id', createdBy: 'created_by' },
	testCase: {
		id: 'id',
		projectId: 'project_id',
		key: 'key',
		latestVersionId: 'latest_version_id',
		sortOrder: 'sort_order',
		createdBy: 'created_by'
	},
	testCaseVersion: {
		id: 'id',
		testCaseId: 'test_case_id',
		title: 'title',
		priority: 'priority',
		versionNo: 'version_no',
		precondition: 'precondition',
		steps: 'steps',
		updatedBy: 'updated_by'
	},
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
	and: vi.fn((...args: unknown[]) => args),
	sql: Object.assign(
		(strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
		{ raw: (s: string) => s }
	),
	inArray: vi.fn((a: unknown, b: unknown) => [a, b])
}));

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const { registerTemplateTools } = await import('./templates');

const PROJECT_ID = 1;

type ContentArray = Array<{ type: string; text: string }>;
function parseResult(result: unknown) {
	const toolResult = result as { content?: unknown };
	return JSON.parse(((result as { content?: unknown }).content as ContentArray)[0].text);
}

async function createClient() {
	const server = new McpServer({ name: 'test', version: '1.0.0' });
	registerTemplateTools(server, PROJECT_ID);
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	const client = new Client({ name: 'test-client', version: '1.0.0' });
	await client.connect(clientTransport);
	return { client, close: () => clientTransport.close() };
}

const sampleTemplate = {
	id: 1,
	projectId: 1,
	name: 'Login Template',
	description: 'Template for login tests',
	precondition: 'User exists in DB',
	steps: [{ order: 1, action: 'Enter credentials', expected: 'Login success' }],
	priority: 'HIGH',
	createdBy: 'user-1',
	createdAt: new Date('2025-01-01'),
	updatedAt: new Date('2025-01-01')
};

function mockCreateFromTemplateTransaction(returningRows: unknown[][]) {
	const txUpdateChain = {
		set: vi.fn().mockReturnThis(),
		where: vi.fn().mockReturnThis(),
		then: (resolve: (v: unknown) => void) => Promise.resolve(undefined).then(resolve)
	};

	mockDb.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
		let insertCallCount = 0;
		const tx = {
			insert: vi.fn().mockImplementation(() => {
				const rows = returningRows[insertCallCount++] ?? [];
				return {
					values: vi.fn().mockReturnThis(),
					returning: vi.fn().mockReturnThis(),
					then: (resolve: (v: unknown) => void) => Promise.resolve(rows).then(resolve)
				};
			}),
			update: vi.fn().mockReturnValue(txUpdateChain)
		};
		return fn(tx);
	});

	return txUpdateChain;
}

describe('MCP template tools', () => {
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

	// ── get-template ─────────────────────────────────────

	describe('get-template', () => {
		it('should return template by ID', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(sampleTemplate);

			const result = await client.callTool({ name: 'get-template', arguments: { templateId: 1 } });

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.name).toBe('Login Template');
			expect(parsed.priority).toBe('HIGH');
		});

		it('should return error when not found', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'get-template',
				arguments: { templateId: 999 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Template not found'
			);
		});
	});

	// ── create-template ──────────────────────────────────

	describe('create-template', () => {
		it('should create a template with steps', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			mockInsertReturning(mockDb, [sampleTemplate]);

			const result = await client.callTool({
				name: 'create-template',
				arguments: {
					name: 'Login Template',
					description: 'Template for login tests',
					priority: 'HIGH',
					steps: [{ action: 'Enter credentials', expected: 'Login success' }]
				}
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.name).toBe('Login Template');
		});

		it('should reject an empty template name', async () => {
			const result = await client.callTool({
				name: 'create-template',
				arguments: { name: '   ' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Template name is required'
			);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject steps without an expected result', async () => {
			const result = await client.callTool({
				name: 'create-template',
				arguments: { name: 'Template', steps: [{ action: 'Do thing' }] }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Step expected result must be a string'
			);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject unknown step fields before project lookup', async () => {
			const result = await client.callTool({
				name: 'create-template',
				arguments: {
					name: 'Template',
					steps: [{ action: 'Do thing', expected: 'Done', id: 'client-only' }]
				}
			});

			expect(result.isError).toBe(true);
			expect(mockDb.query.project.findFirst).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return error when project not found', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'create-template',
				arguments: { name: 'Template' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Project not found'
			);
		});

		it('should return error when template insert returns no row', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			mockInsertReturning(mockDb, []);

			const result = await client.callTool({
				name: 'create-template',
				arguments: { name: 'Template' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Failed to create template'
			);
		});
	});

	// ── create-test-case-from-template ───────────────────

	describe('create-test-case-from-template', () => {
		it('should create a test case from template', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(sampleTemplate);
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			mockSelectResult(mockDb, [{ maxKey: 'TC-0005' }]);

			const createdTc = { id: 16, projectId: 1, key: 'TC-0006', createdBy: 'user-1', sortOrder: 6 };
			const createdVersion = {
				id: 160,
				testCaseId: 16,
				versionNo: 1,
				title: 'From template',
				priority: 'HIGH'
			};
			const txUpdateChain = mockCreateFromTemplateTransaction([[createdTc], [createdVersion]]);

			const result = await client.callTool({
				name: 'create-test-case-from-template',
				arguments: { templateId: 1, title: 'From template' }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.key).toBe('TC-0006');
			expect(parsed.latestVersion.title).toBe('From template');
			expect(txUpdateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', createdTc.id],
					['project_id', PROJECT_ID]
				])
			);
		});

		it('should return error when template not found', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'create-test-case-from-template',
				arguments: { templateId: 999, title: 'Test' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Template not found'
			);
		});

		it('should reject an empty test case title', async () => {
			const result = await client.callTool({
				name: 'create-test-case-from-template',
				arguments: { templateId: 1, title: '   ' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Title is required'
			);
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
		});

		it('should return error when project not found', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(sampleTemplate);
			mockDb.query.project.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'create-test-case-from-template',
				arguments: { templateId: 1, title: 'Test' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Project not found'
			);
		});

		it('should return error when test case insert returns no row', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(sampleTemplate);
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			mockSelectResult(mockDb, [{ maxKey: 'TC-0005' }]);
			mockCreateFromTemplateTransaction([[]]);

			const result = await client.callTool({
				name: 'create-test-case-from-template',
				arguments: { templateId: 1, title: 'From template' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Failed to create test case'
			);
		});

		it('should return error when version insert returns no row', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(sampleTemplate);
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			mockSelectResult(mockDb, [{ maxKey: 'TC-0005' }]);
			mockCreateFromTemplateTransaction([
				[{ id: 16, projectId: 1, key: 'TC-0006', createdBy: 'user-1', sortOrder: 6 }],
				[]
			]);

			const result = await client.callTool({
				name: 'create-test-case-from-template',
				arguments: { templateId: 1, title: 'From template' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Failed to create test case version'
			);
		});
	});

	// ── update-template ─────────────────────────────────

	describe('update-template', () => {
		it('should update a template', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(sampleTemplate);
			const updateChain = mockUpdateReturning(mockDb, [
				{ ...sampleTemplate, name: 'Updated Template', priority: 'LOW' }
			]);

			const result = await client.callTool({
				name: 'update-template',
				arguments: { templateId: 1, name: 'Updated Template', priority: 'LOW' }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.name).toBe('Updated Template');
			expect(parsed.priority).toBe('LOW');
			expect(updateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['project_id', PROJECT_ID]
				])
			);
		});

		it('should return error when template not found', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'update-template',
				arguments: { templateId: 999, name: 'Updated' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Template not found'
			);
		});

		it('should reject an empty update', async () => {
			const result = await client.callTool({
				name: 'update-template',
				arguments: { templateId: 1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'No fields to update'
			);
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject an empty update name', async () => {
			const result = await client.callTool({
				name: 'update-template',
				arguments: { templateId: 1, name: '   ' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Template name is required'
			);
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject unknown update step fields before loading the template', async () => {
			const result = await client.callTool({
				name: 'update-template',
				arguments: {
					templateId: 1,
					steps: [{ action: 'Do thing', expected: 'Done', id: 'client-only' }]
				}
			});

			expect(result.isError).toBe(true);
			expect(mockDb.query.testCaseTemplate.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return error when template disappears before update', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(sampleTemplate);
			mockUpdateReturning(mockDb, []);

			const result = await client.callTool({
				name: 'update-template',
				arguments: { templateId: 1, name: 'Updated Template' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Template not found'
			);
		});
	});

	// ── delete-template ─────────────────────────────────

	describe('delete-template', () => {
		it('should delete a template', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(sampleTemplate);
			const deleteChain = mockDeleteReturning(mockDb, [{ id: 1 }]);

			const result = await client.callTool({
				name: 'delete-template',
				arguments: { templateId: 1 }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.success).toBe(true);
			expect(parsed.deletedId).toBe(1);
			expect(mockDb.delete).toHaveBeenCalledTimes(1);
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['project_id', PROJECT_ID]
				])
			);
			expect(deleteChain.returning).toHaveBeenCalledTimes(1);
		});

		it('should return error when template not found', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'delete-template',
				arguments: { templateId: 999 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Template not found'
			);
		});

		it('should return error when template disappears before delete', async () => {
			mockDb.query.testCaseTemplate.findFirst.mockResolvedValue(sampleTemplate);
			mockDeleteReturning(mockDb, []);

			const result = await client.callTool({
				name: 'delete-template',
				arguments: { templateId: 1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Template not found'
			);
		});
	});
});
