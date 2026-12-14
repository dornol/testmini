import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	createMockDb,
	mockDeleteReturning,
	mockInsertReturning,
	mockSelectResult,
	mockUpdateReturning
} from '#lib/server/test-helpers/mock-db.ts';
import { sampleProject } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	project: { id: 'id', createdBy: 'created_by' },
	sharedDataSet: {
		id: 'id',
		projectId: 'project_id',
		name: 'name',
		parameters: 'parameters',
		rows: 'rows',
		createdBy: 'created_by',
		createdAt: 'created_at'
	}
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args)
}));
vi.mock('../helpers', async () => {
	const actual = (await vi.importActual('../helpers')) as Record<string, unknown>;
	return { ...actual };
});

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const { registerSharedDataSetTools } = await import('./shared-datasets');

const PROJECT_ID = 1;

type ContentArray = Array<{ type: string; text: string }>;
function parseResult(result: unknown) {
	const toolResult = result as { content?: unknown };
	return JSON.parse(((result as { content?: unknown }).content as ContentArray)[0].text);
}

async function createClient() {
	const server = new McpServer({ name: 'test', version: '1.0.0' });
	registerSharedDataSetTools(server, PROJECT_ID);
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	const client = new Client({ name: 'test-client', version: '1.0.0' });
	await client.connect(clientTransport);
	return { client, close: () => clientTransport.close() };
}

const sampleDataset = {
	id: 1,
	projectId: 1,
	name: 'Login Credentials',
	parameters: ['username', 'password'],
	rows: [{ username: 'admin', password: 'pass123' }],
	createdBy: 'user-1',
	createdAt: new Date('2025-01-01')
};

describe('MCP shared-dataset tools', () => {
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

	// ── list-shared-datasets ────────────────────────────

	describe('list-shared-datasets', () => {
		it('should return empty list', async () => {
			mockSelectResult(mockDb, []);

			const result = await client.callTool({
				name: 'list-shared-datasets',
				arguments: {}
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed).toEqual([]);
		});

		it('should return shared datasets', async () => {
			mockSelectResult(mockDb, [
				{
					id: 1,
					name: 'Login Credentials',
					parameters: ['username', 'password'],
					createdAt: new Date('2025-01-01')
				}
			]);

			const result = await client.callTool({
				name: 'list-shared-datasets',
				arguments: {}
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed).toHaveLength(1);
			expect(parsed[0].name).toBe('Login Credentials');
			expect(parsed[0].parameters).toEqual(['username', 'password']);
		});
	});

	// ── create-shared-dataset ───────────────────────────

	describe('create-shared-dataset', () => {
		it('should return error when project not found', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'create-shared-dataset',
				arguments: { name: 'Dataset', parameters: ['col1'] }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Project not found'
			);
		});

		it('should create a shared dataset', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			const insertChain = mockInsertReturning(mockDb, [sampleDataset]);

			const result = await client.callTool({
				name: 'create-shared-dataset',
				arguments: {
					name: ' Login Credentials ',
					parameters: [' username ', 'password'],
					rows: [{ username: 'admin', password: 'pass123' }]
				}
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.name).toBe('Login Credentials');
			expect(parsed.parameters).toEqual(['username', 'password']);
			expect(insertChain.values).toHaveBeenCalledWith(
				expect.objectContaining({
					name: 'Login Credentials',
					parameters: ['username', 'password'],
					rows: [{ username: 'admin', password: 'pass123' }]
				})
			);
		});

		it('should reject empty names before creating a shared dataset', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);

			const result = await client.callTool({
				name: 'create-shared-dataset',
				arguments: { name: '   ', parameters: ['col1'] }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Name is required'
			);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject names with control characters before creating a shared dataset', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);

			const result = await client.callTool({
				name: 'create-shared-dataset',
				arguments: { name: 'Login\u0000Data', parameters: ['col1'] }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Name must not contain control characters'
			);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject duplicate parameters before creating a shared dataset', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);

			const result = await client.callTool({
				name: 'create-shared-dataset',
				arguments: { name: 'Dataset', parameters: ['user', ' user '] }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Parameters must be unique'
			);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject parameters with control characters before creating a shared dataset', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);

			const result = await client.callTool({
				name: 'create-shared-dataset',
				arguments: { name: 'Dataset', parameters: ['user', 'pass\u0000word'] }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Parameters must not contain control characters'
			);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject rows with unknown parameters before creating a shared dataset', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);

			const result = await client.callTool({
				name: 'create-shared-dataset',
				arguments: {
					name: 'Dataset',
					parameters: ['user'],
					rows: [{ user: 'admin', password: 'secret' }]
				}
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'unknown parameter'
			);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return error when shared dataset insert returns no row', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(sampleProject);
			mockInsertReturning(mockDb, []);

			const result = await client.callTool({
				name: 'create-shared-dataset',
				arguments: { name: 'Dataset', parameters: ['col1'] }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Failed to create shared dataset'
			);
		});
	});

	// ── delete-shared-dataset ───────────────────────────

	describe('delete-shared-dataset', () => {
		it('should delete a shared dataset', async () => {
			mockDb.query.sharedDataSet.findFirst.mockResolvedValue(sampleDataset);
			mockDeleteReturning(mockDb, [{ id: 1 }]);

			const result = await client.callTool({
				name: 'delete-shared-dataset',
				arguments: { datasetId: 1 }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.success).toBe(true);
			expect(parsed.deletedId).toBe(1);
			expect(mockDb.delete).toHaveBeenCalledTimes(1);
			const deleteChain = mockDb.delete.mock.results[0]?.value as {
				where: ReturnType<typeof vi.fn>;
			};
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['project_id', 1]
				])
			);
		});

		it('should return error when shared dataset not found', async () => {
			mockDb.query.sharedDataSet.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'delete-shared-dataset',
				arguments: { datasetId: 999 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Shared dataset not found'
			);
		});

		it('should return error when shared dataset disappears before delete', async () => {
			mockDb.query.sharedDataSet.findFirst.mockResolvedValue(sampleDataset);
			mockDeleteReturning(mockDb, []);

			const result = await client.callTool({
				name: 'delete-shared-dataset',
				arguments: { datasetId: 1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Shared dataset not found'
			);
		});
	});

	// ── update-shared-dataset ───────────────────────────

	describe('update-shared-dataset', () => {
		it('should update a shared dataset', async () => {
			mockDb.query.sharedDataSet.findFirst.mockResolvedValue(sampleDataset);
			const updateChain = mockUpdateReturning(mockDb, [
				{ ...sampleDataset, name: 'Updated Dataset', parameters: ['email', 'password'] }
			]);

			const result = await client.callTool({
				name: 'update-shared-dataset',
				arguments: { datasetId: 1, name: ' Updated Dataset ', parameters: [' email ', 'password'] }
			});

			expect(result.isError).toBeFalsy();
			const parsed = parseResult(result);
			expect(parsed.name).toBe('Updated Dataset');
			expect(parsed.parameters).toEqual(['email', 'password']);
			expect(updateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['project_id', 1]
				])
			);
			expect(updateChain.set).toHaveBeenCalledWith(
				expect.objectContaining({
					name: 'Updated Dataset',
					parameters: ['email', 'password']
				})
			);
		});

		it('should reject empty updates', async () => {
			const result = await client.callTool({
				name: 'update-shared-dataset',
				arguments: { datasetId: 1 }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'No fields to update'
			);
			expect(mockDb.query.sharedDataSet.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return error when shared dataset disappears before update', async () => {
			mockDb.query.sharedDataSet.findFirst.mockResolvedValue(sampleDataset);
			mockUpdateReturning(mockDb, []);

			const result = await client.callTool({
				name: 'update-shared-dataset',
				arguments: { datasetId: 1, name: 'Updated Dataset' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Shared dataset not found'
			);
		});

		it('should reject rows that do not match existing parameters before updating', async () => {
			mockDb.query.sharedDataSet.findFirst.mockResolvedValue(sampleDataset);

			const result = await client.callTool({
				name: 'update-shared-dataset',
				arguments: { datasetId: 1, rows: [{ email: 'a@example.com' }] }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'unknown parameter'
			);
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject parameters with control characters before updating', async () => {
			const result = await client.callTool({
				name: 'update-shared-dataset',
				arguments: { datasetId: 1, parameters: ['user', 'pass\u0000word'] }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Parameters must not contain control characters'
			);
			expect(mockDb.query.sharedDataSet.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject rows against updated parameters before lookup', async () => {
			const result = await client.callTool({
				name: 'update-shared-dataset',
				arguments: {
					datasetId: 1,
					parameters: ['user'],
					rows: [{ password: 'secret' }]
				}
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toContain(
				'unknown parameter'
			);
			expect(mockDb.query.sharedDataSet.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should validate rows against updated parameters', async () => {
			mockDb.query.sharedDataSet.findFirst.mockResolvedValue(sampleDataset);
			const updateChain = mockUpdateReturning(mockDb, [
				{ ...sampleDataset, parameters: ['email'], rows: [{ email: 'a@example.com' }] }
			]);

			const result = await client.callTool({
				name: 'update-shared-dataset',
				arguments: {
					datasetId: 1,
					parameters: [' email '],
					rows: [{ email: 'a@example.com' }]
				}
			});

			expect(result.isError).toBeFalsy();
			expect(updateChain.set).toHaveBeenCalledWith(
				expect.objectContaining({
					parameters: ['email'],
					rows: [{ email: 'a@example.com' }]
				})
			);
		});

		it('should return error when shared dataset not found', async () => {
			mockDb.query.sharedDataSet.findFirst.mockResolvedValue(null);

			const result = await client.callTool({
				name: 'update-shared-dataset',
				arguments: { datasetId: 999, name: 'Updated' }
			});

			expect(result.isError).toBe(true);
			expect(((result as { content?: unknown }).content as ContentArray)[0].text).toBe(
				'Shared dataset not found'
			);
		});
	});
});
