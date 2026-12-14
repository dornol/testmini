import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockInsertReturning } from '#lib/server/test-helpers/mock-db.ts';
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
		createdBy: 'created_by',
		createdAt: 'created_at'
	},
	issueTrackerConfig: {
		projectId: 'project_id',
		provider: 'provider'
	},
	testCase: { id: 'id', projectId: 'project_id' },
	testExecution: { id: 'id' }
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args),
	desc: vi.fn((a: unknown) => ['desc', a])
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

const { GET, POST } = await import('./+server');

const PARAMS = { projectId: '1' };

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

describe('/api/projects/[projectId]/issue-links', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockDb.query.issueTrackerConfig = { findFirst: vi.fn() };
		mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
		mockDb.query.testExecution.findFirst.mockResolvedValue({
			id: 200,
			testRun: { projectId: 1 }
		});
	});

	// ── GET ─────────────────────────────────────────────
	describe('GET', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({ params: PARAMS, user: null });
			await expect(GET(event)).rejects.toThrow();
		});

		it('should return empty array when no links exist', async () => {
			const event = createMockEvent({ params: PARAMS, user: testUser });
			// default chain resolves to []
			const response = await GET(event);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual([]);
		});

		it('should pass testCaseId filter from search params', async () => {
			const event = createMockEvent({
				params: PARAMS,
				user: testUser,
				searchParams: { testCaseId: '10' }
			});

			const response = await GET(event);
			expect(response.status).toBe(200);
		});

		it('should pass testExecutionId filter from search params', async () => {
			const event = createMockEvent({
				params: PARAMS,
				user: testUser,
				searchParams: { testExecutionId: '200' }
			});

			const response = await GET(event);
			expect(response.status).toBe(200);
		});

		it('should reject invalid testCaseId filter', async () => {
			const cases = [
				'abc',
				'0',
				'-1',
				'+1',
				'01',
				'1.5',
				'1e3',
				' 1',
				'1 ',
				String(Number.MAX_SAFE_INTEGER + 1)
			];

			for (const testCaseId of cases) {
				vi.clearAllMocks();

				const event = createMockEvent({
					params: PARAMS,
					user: testUser,
					searchParams: { testCaseId }
				});

				const response = await GET(event);

				expect(response.status).toBe(400);
				expect((await response.json()).error).toContain('testCaseId must be a positive integer');
				expect(mockDb.select).not.toHaveBeenCalled();
			}
		});

		it('should reject invalid testExecutionId filter', async () => {
			const cases = [
				'abc',
				'0',
				'-1',
				'+1',
				'01',
				'1.5',
				'1e3',
				' 1',
				'1 ',
				String(Number.MAX_SAFE_INTEGER + 1)
			];

			for (const testExecutionId of cases) {
				vi.clearAllMocks();

				const event = createMockEvent({
					params: PARAMS,
					user: testUser,
					searchParams: { testExecutionId }
				});

				const response = await GET(event);

				expect(response.status).toBe(400);
				expect((await response.json()).error).toContain(
					'testExecutionId must be a positive integer'
				);
				expect(mockDb.select).not.toHaveBeenCalled();
			}
		});
	});

	// ── POST ────────────────────────────────────────────
	describe('POST', () => {
		it('should return 401 when not authenticated', async () => {
			const event = createMockEvent({ method: 'POST', params: PARAMS, user: null, body: {} });
			await expect(POST(event)).rejects.toThrow();
		});

		it('should reject missing externalUrl', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: { testCaseId: 10, externalUrl: '' }
			});

			const response = await POST(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('External URL is required');
		});

		it('should reject invalid external URL', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: { testCaseId: 10, externalUrl: 'not-a-url' }
			});

			const response = await POST(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('Invalid external URL');
		});

		it('should reject non-http URL', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: { testCaseId: 10, externalUrl: 'ftp://example.com/issue' }
			});

			const response = await POST(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('http or https');
		});

		it('should reject when neither testCaseId nor testExecutionId provided', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: { externalUrl: 'https://github.com/org/repo/issues/1' }
			});

			const response = await POST(event);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('testCaseId or testExecutionId');
		});

		it('should reject non-object request body', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: null
			});

			const response = await POST(event);

			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('Invalid request body');
		});

		it('should reject unknown fields before creating link', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: {
					testCaseId: 10,
					externalUrl: 'https://github.com/org/repo/issues/1',
					provider: 'GITHUB'
				}
			});

			const response = await POST(event);

			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('Invalid issue link field');
			expect(mockDb.query.issueTrackerConfig.findFirst).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject invalid testCaseId', async () => {
			const cases = [
				'abc',
				0,
				-1,
				1.5,
				Number.MAX_SAFE_INTEGER + 1,
				'+1',
				'01',
				'1.5',
				'1e3',
				' 1',
				'1 ',
				{}
			];

			for (const testCaseId of cases) {
				vi.clearAllMocks();

				const event = createMockEvent({
					method: 'POST',
					params: PARAMS,
					user: testUser,
					body: { testCaseId, externalUrl: 'https://github.com/org/repo/issues/1' }
				});

				const response = await POST(event);

				expect(response.status).toBe(400);
				expect((await response.json()).error).toContain('testCaseId must be a positive integer');
				expect(mockDb.query.issueTrackerConfig.findFirst).not.toHaveBeenCalled();
				expect(mockDb.insert).not.toHaveBeenCalled();
			}
		});

		it('should reject invalid testExecutionId', async () => {
			const cases = [
				'abc',
				0,
				-1,
				1.5,
				Number.MAX_SAFE_INTEGER + 1,
				'+1',
				'01',
				'1.5',
				'1e3',
				' 1',
				'1 ',
				{}
			];

			for (const testExecutionId of cases) {
				vi.clearAllMocks();

				const event = createMockEvent({
					method: 'POST',
					params: PARAMS,
					user: testUser,
					body: { testExecutionId, externalUrl: 'https://github.com/org/repo/issues/1' }
				});

				const response = await POST(event);

				expect(response.status).toBe(400);
				expect((await response.json()).error).toContain(
					'testExecutionId must be a positive integer'
				);
				expect(mockDb.query.issueTrackerConfig.findFirst).not.toHaveBeenCalled();
				expect(mockDb.insert).not.toHaveBeenCalled();
			}
		});

		it('should reject external URL with credentials', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: { testCaseId: 10, externalUrl: 'https://user:password@example.com/issue/1' }
			});

			const response = await POST(event);

			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('must not include credentials');
		});

		it('should reject non-string external key', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: {
					testCaseId: 10,
					externalUrl: 'https://github.com/org/repo/issues/1',
					externalKey: 123
				}
			});

			const response = await POST(event);

			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('External key must be a string');
		});

		it('should reject non-string title', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: {
					testCaseId: 10,
					externalUrl: 'https://github.com/org/repo/issues/1',
					title: { text: 'Login bug' }
				}
			});

			const response = await POST(event);

			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('Title must be a string');
		});

		it('should create link with testCaseId', async () => {
			mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue({
				provider: 'GITHUB'
			});
			mockInsertReturning(mockDb, [sampleLink]);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: {
					testCaseId: 10,
					externalUrl: 'https://company.atlassian.net/browse/PROJ-123',
					externalKey: 'PROJ-123',
					title: 'Login bug'
				}
			});

			const response = await POST(event);
			expect(response.status).toBe(201);

			const body = await response.json();
			expect(body.externalUrl).toBe('https://company.atlassian.net/browse/PROJ-123');
			expect(body.externalKey).toBe('PROJ-123');
		});

		it('should return 500 when issue link insert returns no row', async () => {
			mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue({
				provider: 'GITHUB'
			});
			mockInsertReturning(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: {
					testCaseId: 10,
					externalUrl: 'https://company.atlassian.net/browse/PROJ-123'
				}
			});

			await expect(POST(event)).rejects.toMatchObject({ status: 500 });
		});

		it('should reject testCaseId outside the project before creating link', async () => {
			mockDb.query.testCase.findFirst.mockResolvedValue(null);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: {
					testCaseId: 999,
					externalUrl: 'https://github.com/org/repo/issues/1'
				}
			});

			const response = await POST(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('Test case not found');
			expect(mockDb.query.issueTrackerConfig.findFirst).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should create link with testExecutionId', async () => {
			mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(null);
			mockInsertReturning(mockDb, [{ ...sampleLink, testCaseId: null, testExecutionId: 200 }]);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: {
					testExecutionId: 200,
					externalUrl: 'https://github.com/org/repo/issues/1'
				}
			});

			const response = await POST(event);
			expect(response.status).toBe(201);
		});

		it('should reject testExecutionId outside the project before creating link', async () => {
			mockDb.query.testExecution.findFirst.mockResolvedValue({
				id: 999,
				testRun: { projectId: 2 }
			});

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: {
					testExecutionId: 999,
					externalUrl: 'https://github.com/org/repo/issues/1'
				}
			});

			const response = await POST(event);
			const body = await response.json();

			expect(response.status).toBe(400);
			expect(body.error).toContain('Test execution not found');
			expect(mockDb.query.issueTrackerConfig.findFirst).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should default provider to CUSTOM when no config exists', async () => {
			mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(null);
			mockInsertReturning(mockDb, [{ ...sampleLink, provider: 'CUSTOM' }]);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				body: {
					testCaseId: 10,
					externalUrl: 'https://example.com/issue/1'
				}
			});

			const response = await POST(event);
			expect(response.status).toBe(201);
			expect(mockDb.insert).toHaveBeenCalled();
		});

		it('should reject invalid JSON body', async () => {
			const request = new Request('http://localhost/api/test', {
				method: 'POST',
				headers: { 'Content-Type': 'text/plain' },
				body: 'not json'
			});

			const event = createMockEvent({ method: 'POST', params: PARAMS, user: testUser });
			(event as Record<string, unknown>).request = request;

			await expect(POST(event)).rejects.toThrow();
		});
	});
});
