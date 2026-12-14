import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockInsertReturning } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();
const mockCreateExternalIssue = vi.fn();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	issueTrackerConfig: {
		projectId: 'project_id',
		provider: 'provider'
	},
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
	testCase: { id: 'id', projectId: 'project_id' },
	testExecution: { id: 'id' }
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
vi.mock('#lib/server/issue-tracker.ts', () => ({
	createExternalIssue: mockCreateExternalIssue
}));
vi.mock('$app/env/private', async () =>
	(await import('#lib/server/test-helpers/env-mock.ts')).envModule({
		ORIGIN: 'https://testmini.example.com'
	})
);

const { POST } = await import('./+server');

const PARAMS = { projectId: '1' };

const sampleConfig = {
	id: 1,
	projectId: 1,
	provider: 'JIRA',
	baseUrl: 'https://company.atlassian.net',
	apiToken: 'user@test.com:token',
	projectKey: 'PROJ',
	customTemplate: null,
	enabled: true
};

const sampleCreatedLink = {
	id: 1,
	projectId: 1,
	testCaseId: 10,
	testExecutionId: null,
	externalUrl: 'https://company.atlassian.net/browse/PROJ-456',
	externalKey: 'PROJ-456',
	title: 'Login fails on mobile',
	status: null,
	provider: 'JIRA',
	createdBy: 'user-1',
	createdAt: new Date('2025-01-01')
};

describe('/api/projects/[projectId]/issue-links/create-issue', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockDb.query.issueTrackerConfig = { findFirst: vi.fn() };
		mockDb.query.testCase.findFirst.mockResolvedValue({ id: 10, projectId: 1 });
		mockDb.query.testExecution.findFirst.mockResolvedValue({
			id: 200,
			testRun: { projectId: 1 }
		});
	});

	it('should return 401 when not authenticated', async () => {
		const event = createMockEvent({ method: 'POST', params: PARAMS, user: null, body: {} });
		await expect(POST(event)).rejects.toThrow();
	});

	it('should reject missing title', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: '', description: 'desc' }
		});

		const response = await POST(event);
		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('Title is required');
	});

	it('should reject when neither testCaseId nor testExecutionId provided', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { title: 'Bug title', description: 'desc' }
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
				body: { testCaseId, title: 'Bug title', description: 'desc' }
			});

			const response = await POST(event);

			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('testCaseId must be a positive integer');
			expect(mockDb.query.issueTrackerConfig.findFirst).not.toHaveBeenCalled();
			expect(mockCreateExternalIssue).not.toHaveBeenCalled();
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
				body: { testExecutionId, title: 'Bug title', description: 'desc' }
			});

			const response = await POST(event);

			expect(response.status).toBe(400);
			expect((await response.json()).error).toContain('testExecutionId must be a positive integer');
			expect(mockDb.query.issueTrackerConfig.findFirst).not.toHaveBeenCalled();
			expect(mockCreateExternalIssue).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		}
	});

	it('should reject non-string description', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: 'Bug title', description: { text: 'desc' } }
		});

		const response = await POST(event);

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('Description must be a string');
	});

	it('should reject control characters before creating an external issue', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: {
				testCaseId: 10,
				title: 'Bug title\nInjected: yes',
				description: 'desc'
			}
		});

		const response = await POST(event);

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('Title contains invalid characters');
		expect(mockDb.query.issueTrackerConfig.findFirst).not.toHaveBeenCalled();
		expect(mockCreateExternalIssue).not.toHaveBeenCalled();
		expect(mockDb.insert).not.toHaveBeenCalled();
	});

	it('should return 404 when issue tracker not configured', async () => {
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(null);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: 'Bug', description: 'desc' }
		});

		const response = await POST(event);
		expect(response.status).toBe(404);
		expect((await response.json()).error).toContain('not configured');
	});

	it('should reject testCaseId outside the project before issue tracker lookup', async () => {
		mockDb.query.testCase.findFirst.mockResolvedValue(null);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 999, title: 'Bug', description: 'desc' }
		});

		const response = await POST(event);
		const body = await response.json();

		expect(response.status).toBe(400);
		expect(body.error).toContain('Test case not found');
		expect(mockDb.query.issueTrackerConfig.findFirst).not.toHaveBeenCalled();
		expect(mockCreateExternalIssue).not.toHaveBeenCalled();
		expect(mockDb.insert).not.toHaveBeenCalled();
	});

	it('should reject testExecutionId outside the project before creating external issue', async () => {
		mockDb.query.testExecution.findFirst.mockResolvedValue({
			id: 999,
			testRun: { projectId: 2 }
		});

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testExecutionId: 999, title: 'Bug', description: 'desc' }
		});

		const response = await POST(event);
		const body = await response.json();

		expect(response.status).toBe(400);
		expect(body.error).toContain('Test execution not found');
		expect(mockDb.query.issueTrackerConfig.findFirst).not.toHaveBeenCalled();
		expect(mockCreateExternalIssue).not.toHaveBeenCalled();
		expect(mockDb.insert).not.toHaveBeenCalled();
	});

	it('should reject when issue tracker is disabled', async () => {
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue({
			...sampleConfig,
			enabled: false
		});

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: 'Bug', description: 'desc' }
		});

		const response = await POST(event);
		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('disabled');
	});

	it('should create external issue and return link', async () => {
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockCreateExternalIssue.mockResolvedValue({
			url: 'https://company.atlassian.net/browse/PROJ-456',
			key: 'PROJ-456',
			title: 'Login fails on mobile'
		});
		mockInsertReturning(mockDb, [sampleCreatedLink]);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: 'Login fails on mobile', description: 'Steps to reproduce...' }
		});

		const response = await POST(event);
		expect(response.status).toBe(201);

		const body = await response.json();
		expect(body.externalUrl).toBe('https://company.atlassian.net/browse/PROJ-456');
		expect(body.externalKey).toBe('PROJ-456');
		expect(body.provider).toBe('JIRA');
	});

	it('should return 500 when created external issue cannot be linked locally', async () => {
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockCreateExternalIssue.mockResolvedValue({
			url: 'https://company.atlassian.net/browse/PROJ-456',
			key: 'PROJ-456',
			title: 'Login fails on mobile'
		});
		mockInsertReturning(mockDb, []);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: 'Login fails on mobile', description: 'Steps to reproduce...' }
		});

		await expect(POST(event)).rejects.toMatchObject({ status: 500 });
	});

	it('should pass correct config to createExternalIssue', async () => {
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockCreateExternalIssue.mockResolvedValue({
			url: 'https://example.com/issue/1',
			key: 'KEY-1',
			title: 'Test'
		});
		mockInsertReturning(mockDb, [sampleCreatedLink]);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: 'Test', description: 'Description' }
		});

		await POST(event);

		expect(mockCreateExternalIssue).toHaveBeenCalledWith(
			{
				provider: 'JIRA',
				baseUrl: 'https://company.atlassian.net',
				apiToken: 'user@test.com:token',
				projectKey: 'PROJ',
				customTemplate: null
			},
			'Test',
			'Description',
			'https://testmini.example.com/projects/1/test-cases/10'
		);
	});

	it('should handle external issue creation failure', async () => {
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockCreateExternalIssue.mockRejectedValue(new Error('Jira returned 401: Unauthorized'));

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: 'Bug', description: 'desc' }
		});

		const response = await POST(event);
		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('Jira returned 401');
	});

	it('should redact API tokens from external issue creation failures', async () => {
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		const encodedToken = Buffer.from('user@test.com:token', 'utf8').toString('base64');
		mockCreateExternalIssue.mockRejectedValue(
			new Error(`Jira returned 401: Authorization: Basic ${encodedToken}`)
		);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: 'Bug', description: 'desc' }
		});

		const response = await POST(event);
		const body = await response.json();

		expect(response.status).toBe(400);
		expect(body.error).toContain('Jira returned 401');
		expect(body.error).not.toContain(encodedToken);
		expect(body.error).not.toContain('token');
		expect(body.error).toContain('[redacted]');
	});

	it('should reject malformed external issue URLs returned by provider', async () => {
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockCreateExternalIssue.mockResolvedValue({
			url: 'javascript:alert(1)',
			key: 'KEY-1',
			title: 'Bug'
		});

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: 'Bug', description: 'desc' }
		});

		const response = await POST(event);

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('External issue URL must use http or https');
		expect(mockDb.insert).not.toHaveBeenCalled();
	});

	it('should handle non-Error exceptions from external issue creation', async () => {
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockCreateExternalIssue.mockRejectedValue('string error');

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testCaseId: 10, title: 'Bug', description: 'desc' }
		});

		const response = await POST(event);
		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('Failed to create external issue');
	});

	it('should work with testExecutionId instead of testCaseId', async () => {
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockCreateExternalIssue.mockResolvedValue({
			url: 'https://example.com/issue/1',
			key: 'KEY-1',
			title: 'Exec bug'
		});
		mockInsertReturning(mockDb, [{ ...sampleCreatedLink, testCaseId: null, testExecutionId: 200 }]);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser,
			body: { testExecutionId: 200, title: 'Exec bug', description: 'Failure in test' }
		});

		const response = await POST(event);
		expect(response.status).toBe(201);
	});
});
