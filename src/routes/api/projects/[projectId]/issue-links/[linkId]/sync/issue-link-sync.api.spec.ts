import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockUpdateReturning } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();
const mockFetchIssueStatus = vi.fn();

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
		statusSyncedAt: 'status_synced_at',
		provider: 'provider',
		createdBy: 'created_by',
		createdAt: 'created_at'
	},
	issueTrackerConfig: {
		projectId: 'project_id',
		provider: 'provider'
	},
	testCase: {
		id: 'id',
		projectId: 'project_id',
		retestNeeded: 'retest_needed'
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
vi.mock('#lib/server/issue-tracker.ts', () => ({
	fetchIssueStatus: mockFetchIssueStatus
}));

const { POST } = await import('./+server');

const PARAMS = { projectId: '1', linkId: '10' };

const sampleLink = {
	id: 10,
	projectId: 1,
	testCaseId: 5,
	testExecutionId: null,
	externalUrl: 'https://company.atlassian.net/browse/PROJ-123',
	externalKey: 'PROJ-123',
	title: 'Login bug',
	status: null,
	provider: 'JIRA',
	createdBy: 'user-1',
	createdAt: new Date('2025-01-01')
};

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

describe('/api/projects/[projectId]/issue-links/[linkId]/sync', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockDb.query.issueLink = { findFirst: vi.fn() };
		mockDb.query.issueTrackerConfig = { findFirst: vi.fn() };
	});

	it('should return 401 when not authenticated', async () => {
		const event = createMockEvent({ method: 'POST', params: PARAMS, user: null });
		await expect(POST(event)).rejects.toThrow();
	});

	it('should return 404 when link not found', async () => {
		mockDb.query.issueLink.findFirst.mockResolvedValue(undefined);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		const response = await POST(event);
		expect(response.status).toBe(404);
		expect((await response.json()).error).toContain('not found');
	});

	it('should reject sync for CUSTOM provider', async () => {
		mockDb.query.issueLink.findFirst.mockResolvedValue({
			...sampleLink,
			provider: 'CUSTOM'
		});

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		const response = await POST(event);
		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('custom');
	});

	it('should return 404 when issue tracker not configured', async () => {
		mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(undefined);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		const response = await POST(event);
		expect(response.status).toBe(404);
		expect((await response.json()).error).toContain('not configured');
	});

	it('should sync issue status successfully', async () => {
		mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockFetchIssueStatus.mockResolvedValue({
			status: 'In Progress',
			statusCategory: 'IN_PROGRESS'
		});
		const updatedLink = { ...sampleLink, status: 'In Progress', statusSyncedAt: new Date() };
		const updateChain = mockUpdateReturning(mockDb, [updatedLink]);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		const response = await POST(event);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.status).toBe('In Progress');
		expect(body.statusCategory).toBe('IN_PROGRESS');
		expect(updateChain.where).toHaveBeenCalledWith(
			expect.arrayContaining([
				['id', 10],
				['project_id', 1]
			])
		);
	});

	it('should pass correct config to fetchIssueStatus', async () => {
		mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockFetchIssueStatus.mockResolvedValue({ status: 'Done', statusCategory: 'DONE' });
		mockUpdateReturning(mockDb, [{ ...sampleLink, status: 'Done' }]);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		await POST(event);

		expect(mockFetchIssueStatus).toHaveBeenCalledWith(
			{
				provider: 'JIRA',
				baseUrl: 'https://company.atlassian.net',
				apiToken: 'user@test.com:token',
				projectKey: 'PROJ',
				customTemplate: null
			},
			'https://company.atlassian.net/browse/PROJ-123',
			'PROJ-123'
		);
	});

	it('should mark linked test case as retest needed when issue is resolved', async () => {
		mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockFetchIssueStatus.mockResolvedValue({ status: 'Done', statusCategory: 'done' });

		const linkUpdateChain = {
			set: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			returning: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) =>
				Promise.resolve([{ ...sampleLink, status: 'Done', statusSyncedAt: new Date() }]).then(r)
		};
		const retestUpdateChain = {
			set: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			returning: vi.fn().mockResolvedValue([{ id: 5 }])
		};
		const txUpdate = vi
			.fn()
			.mockReturnValueOnce(linkUpdateChain)
			.mockReturnValueOnce(retestUpdateChain);
		mockDb.transaction.mockImplementationOnce(async (fn) => fn({ update: txUpdate }));

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		const response = await POST(event);
		expect(response.status).toBe(200);
		expect(mockDb.transaction).toHaveBeenCalledTimes(1);
		expect(txUpdate).toHaveBeenCalledTimes(2);
		expect(txUpdate).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: 'id' }));
		expect(txUpdate).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ retestNeeded: 'retest_needed' })
		);
		expect(linkUpdateChain.where).toHaveBeenCalledWith(
			expect.arrayContaining([
				['id', 10],
				['project_id', 1]
			])
		);
		expect(retestUpdateChain.where).toHaveBeenCalledWith(
			expect.arrayContaining([
				['id', 5],
				['project_id', 1]
			])
		);
		expect(retestUpdateChain.returning).toHaveBeenCalledWith({ id: 'id' });
		expect(mockDb.update).not.toHaveBeenCalled();
	});

	it('should return 404 when local issue link disappears during resolved sync', async () => {
		mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockFetchIssueStatus.mockResolvedValue({ status: 'Done', statusCategory: 'done' });

		const linkUpdateChain = {
			set: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			returning: vi.fn().mockResolvedValue([])
		};
		const txUpdate = vi.fn().mockReturnValueOnce(linkUpdateChain);
		mockDb.transaction.mockImplementationOnce(async (fn) => fn({ update: txUpdate }));

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		await expect(POST(event)).rejects.toMatchObject({ status: 404 });
		expect(txUpdate).toHaveBeenCalledTimes(1);
		expect(linkUpdateChain.returning).toHaveBeenCalled();
	});

	it('should return 404 when linked test case disappears during resolved sync', async () => {
		mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockFetchIssueStatus.mockResolvedValue({ status: 'Done', statusCategory: 'done' });

		const linkUpdateChain = {
			set: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			returning: vi.fn().mockReturnThis(),
			then: (r: (v: unknown) => void) =>
				Promise.resolve([{ ...sampleLink, status: 'Done', statusSyncedAt: new Date() }]).then(r)
		};
		const retestUpdateChain = {
			set: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			returning: vi.fn().mockResolvedValue([])
		};
		const txUpdate = vi
			.fn()
			.mockReturnValueOnce(linkUpdateChain)
			.mockReturnValueOnce(retestUpdateChain);
		mockDb.transaction.mockImplementationOnce(async (fn) => fn({ update: txUpdate }));

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		await expect(POST(event)).rejects.toMatchObject({ status: 404 });
		expect(txUpdate).toHaveBeenCalledTimes(2);
		expect(retestUpdateChain.returning).toHaveBeenCalledWith({ id: 'id' });
	});

	it('should not mark retest when issue is not resolved', async () => {
		mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockFetchIssueStatus.mockResolvedValue({
			status: 'In Progress',
			statusCategory: 'in_progress'
		});
		mockUpdateReturning(mockDb, [{ ...sampleLink, status: 'In Progress' }]);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		const response = await POST(event);
		expect(response.status).toBe(200);
		// Only one update call: the link status update
		expect(mockDb.update).toHaveBeenCalledTimes(1);
	});

	it('should return 404 when local issue link disappears during non-resolved sync', async () => {
		mockDb.query.issueLink.findFirst.mockResolvedValue(sampleLink);
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockFetchIssueStatus.mockResolvedValue({
			status: 'In Progress',
			statusCategory: 'in_progress'
		});
		mockUpdateReturning(mockDb, []);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		await expect(POST(event)).rejects.toMatchObject({ status: 404 });
	});

	it('should not mark retest when link has no testCaseId', async () => {
		const linkWithoutTestCase = { ...sampleLink, testCaseId: null };
		mockDb.query.issueLink.findFirst.mockResolvedValue(linkWithoutTestCase);
		mockDb.query.issueTrackerConfig.findFirst.mockResolvedValue(sampleConfig);
		mockFetchIssueStatus.mockResolvedValue({ status: 'Done', statusCategory: 'done' });
		mockUpdateReturning(mockDb, [{ ...linkWithoutTestCase, status: 'Done' }]);

		const event = createMockEvent({
			method: 'POST',
			params: PARAMS,
			user: testUser
		});

		const response = await POST(event);
		expect(response.status).toBe(200);
		// Only one update call: the link status update
		expect(mockDb.update).toHaveBeenCalledTimes(1);
	});

	it('should reject invalid link ID', async () => {
		const event = createMockEvent({
			method: 'POST',
			params: { projectId: '1', linkId: 'abc' },
			user: testUser
		});

		await expect(POST(event)).rejects.toThrow();
	});
});
