import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import {
	testUser,
	sampleTestCase,
	sampleTestCaseVersion
} from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	testCase: {
		id: 'id',
		projectId: 'project_id',
		key: 'key',
		groupId: 'group_id',
		latestVersionId: 'latest_version_id'
	},
	testCaseVersion: {
		id: 'id',
		testCaseId: 'test_case_id',
		title: 'title',
		priority: 'priority',
		precondition: 'precondition',
		steps: 'steps',
		expectedResult: 'expected_result'
	},
	testCaseGroup: { id: 'id', name: 'name', projectId: 'project_id' },
	tag: { id: 'id', name: 'name', projectId: 'project_id' },
	testCaseTag: { testCaseId: 'test_case_id', tagId: 'tag_id' },
	testExecution: {
		testRunId: 'test_run_id',
		testCaseVersionId: 'test_case_version_id',
		status: 'status'
	},
	project: { id: 'project.id', selectedRunIds: 'selected_run_ids' }
}));
vi.mock('drizzle-orm', () => ({
	and: vi.fn((...args: unknown[]) => ['and', ...args]),
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	asc: vi.fn((a: unknown) => ['asc', a]),
	inArray: vi.fn((a: unknown, b: unknown) => [a, b])
}));
vi.mock('#lib/server/auth-utils.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/auth-utils.ts')>(
		'#lib/server/auth-utils.ts'
	);
	return {
		...actual,
		requireProjectAccess: vi.fn().mockResolvedValue({ role: 'QA' })
	};
});
vi.mock('#lib/server/test-case-filters.ts', () => ({
	applyExecutionStatusFilter: vi.fn((testCases: unknown[]) => testCases),
	buildTestCaseConditions: vi.fn(() => 'test-case-where'),
	loadTestCaseExecutionMap: vi.fn().mockResolvedValue({}),
	parseTestCaseFilterParams: vi.fn((projectId: number, searchParams: URLSearchParams) => {
		const customFieldFilters: { fieldId: number; value: string }[] = [];
		for (const [key, value] of searchParams.entries()) {
			if (key.startsWith('cf_') && value) {
				const fieldId = Number(key.slice(3));
				if (Number.isSafeInteger(fieldId) && fieldId > 0) {
					customFieldFilters.push({ fieldId, value });
				}
			}
		}
		return {
			projectId,
			search: searchParams.get('search') ?? '',
			priority: searchParams.get('priority') ?? '',
			tagIds: searchParams.get('tagIds') ?? '',
			groupId: searchParams.get('groupId') ?? '',
			createdBy: searchParams.get('createdBy') ?? '',
			assigneeId: searchParams.get('assigneeId') ?? '',
			suiteId: searchParams.get('suiteId') ?? '',
			execStatus: searchParams.get('execStatus') ?? '',
			approvalStatus: searchParams.get('approvalStatus') ?? '',
			retestNeeded: searchParams.get('retestNeeded') ?? '',
			customFieldFilters
		};
	})
}));

const { GET } = await import('./+server');
const authUtils = await import('#lib/server/auth-utils.ts');
const testCaseFilters = await import('#lib/server/test-case-filters.ts');
const drizzle = await import('drizzle-orm');

const PARAMS = { projectId: '1' };

describe('/api/projects/[projectId]/test-cases/export', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(authUtils.requireProjectAccess).mockResolvedValue({ role: 'QA' });
	});

	describe('GET', () => {
		it('should return 401 when unauthenticated', async () => {
			const event = createMockEvent({ method: 'GET', params: PARAMS, user: null });
			await expect(GET(event)).rejects.toThrow();
		});

		it('should return 400 for invalid format', async () => {
			const event = createMockEvent({
				method: 'GET',
				params: PARAMS,
				searchParams: { format: 'xml' },
				user: testUser
			});
			await expect(GET(event)).rejects.toThrow();
		});

		it('should return 400 for invalid selected IDs', async () => {
			const event = createMockEvent({
				method: 'GET',
				params: PARAMS,
				searchParams: { ids: '1,bad' },
				user: testUser
			});

			await expect(GET(event)).rejects.toThrow();
			expect(mockDb.select).not.toHaveBeenCalled();
		});

		it('should return CSV data', async () => {
			const tcRow = {
				id: sampleTestCase.id,
				key: sampleTestCase.key,
				groupId: null,
				title: sampleTestCaseVersion.title,
				priority: sampleTestCaseVersion.priority,
				precondition: sampleTestCaseVersion.precondition,
				steps: sampleTestCaseVersion.steps,
				expectedResult: sampleTestCaseVersion.expectedResult
			};

			let selectCallCount = 0;
			const makeSelectChain = (result: unknown[]) => ({
				from: vi.fn().mockReturnThis(),
				innerJoin: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				orderBy: vi.fn().mockReturnThis(),
				then: (r: (v: unknown) => void) => Promise.resolve(result).then(r)
			});

			mockDb.select.mockImplementation(() => {
				selectCallCount++;
				if (selectCallCount === 1) return makeSelectChain([tcRow]) as never;
				if (selectCallCount === 2) return makeSelectChain([]) as never;
				return makeSelectChain([]) as never;
			});

			const event = createMockEvent({
				method: 'GET',
				params: PARAMS,
				user: testUser
			});
			const response = await GET(event);

			expect(response.status).toBe(200);
			expect(response.headers.get('Content-Type')).toContain('text/csv');
			expect(response.headers.get('Content-Disposition')).toContain('test-cases.csv');

			const text = await response.text();
			expect(text).toContain('Key');
			expect(text).toContain('Title');
			expect(text).toContain(sampleTestCase.key);
		});

		it('should return JSON data when format=json', async () => {
			const tcRow = {
				id: sampleTestCase.id,
				key: sampleTestCase.key,
				groupId: null,
				title: sampleTestCaseVersion.title,
				priority: sampleTestCaseVersion.priority,
				precondition: sampleTestCaseVersion.precondition,
				steps: sampleTestCaseVersion.steps,
				expectedResult: sampleTestCaseVersion.expectedResult
			};

			let selectCallCount = 0;
			const makeSelectChain = (result: unknown[]) => ({
				from: vi.fn().mockReturnThis(),
				innerJoin: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				orderBy: vi.fn().mockReturnThis(),
				then: (r: (v: unknown) => void) => Promise.resolve(result).then(r)
			});

			mockDb.select.mockImplementation(() => {
				selectCallCount++;
				if (selectCallCount === 1) return makeSelectChain([tcRow]) as never;
				if (selectCallCount === 2) return makeSelectChain([]) as never;
				return makeSelectChain([]) as never;
			});

			const event = createMockEvent({
				method: 'GET',
				params: PARAMS,
				searchParams: { format: 'json' },
				user: testUser
			});
			const response = await GET(event);

			expect(response.status).toBe(200);
			expect(response.headers.get('Content-Type')).toContain('application/json');
			expect(response.headers.get('Content-Disposition')).toContain('test-cases.json');

			const body = await response.json();
			expect(body.testCases).toHaveLength(1);
			expect(body.testCases[0].key).toBe(sampleTestCase.key);
		});

		it('should scope export to selected test case IDs', async () => {
			mockDb.select.mockImplementation(() => {
				return {
					from: vi.fn().mockReturnThis(),
					innerJoin: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					orderBy: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) => Promise.resolve([]).then(r)
				} as never;
			});

			const event = createMockEvent({
				method: 'GET',
				params: PARAMS,
				searchParams: { ids: '3,5,3' },
				user: testUser
			});

			const response = await GET(event);

			expect(response.status).toBe(200);
			expect(drizzle.inArray).toHaveBeenCalledWith('id', [3, 5]);
		});

		it('should pass list filters to the export query', async () => {
			mockDb.select.mockImplementation(() => {
				return {
					from: vi.fn().mockReturnThis(),
					innerJoin: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					orderBy: vi.fn().mockReturnThis(),
					then: (r: (v: unknown) => void) => Promise.resolve([]).then(r)
				} as never;
			});

			const event = createMockEvent({
				method: 'GET',
				params: PARAMS,
				searchParams: {
					format: 'csv',
					search: 'login',
					priority: 'HIGH,LOW',
					tagIds: '1,2',
					groupId: 'uncategorized',
					createdBy: 'user-1',
					assigneeId: 'user-2',
					suiteId: '3',
					approvalStatus: 'APPROVED',
					retestNeeded: 'true',
					cf_9: 'mobile'
				},
				user: testUser
			});

			const response = await GET(event);

			expect(response.status).toBe(200);
			expect(testCaseFilters.buildTestCaseConditions).toHaveBeenCalledWith({
				projectId: 1,
				search: 'login',
				priority: 'HIGH,LOW',
				tagIds: '1,2',
				groupId: 'uncategorized',
				createdBy: 'user-1',
				assigneeId: 'user-2',
				suiteId: '3',
				execStatus: '',
				approvalStatus: 'APPROVED',
				retestNeeded: 'true',
				customFieldFilters: [{ fieldId: 9, value: 'mobile' }]
			});
		});
	});
});
