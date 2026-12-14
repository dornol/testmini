import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockUpdateReturning } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();
mockDb.query.issueTrackerConfig = { findFirst: vi.fn() };
const mockRequireProjectRole = vi.fn();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	testCase: {
		id: 'id',
		projectId: 'project_id',
		key: 'key',
		groupId: 'group_id',
		sortOrder: 'sort_order',
		approvalStatus: 'approval_status',
		retestNeeded: 'retest_needed',
		latestVersionId: 'latest_version_id',
		createdBy: 'created_by'
	},
	testCaseVersion: {
		id: 'id',
		testCaseId: 'test_case_id',
		title: 'title',
		priority: 'priority',
		customFields: 'custom_fields',
		updatedBy: 'updated_by'
	},
	testCaseGroup: {
		id: 'id',
		projectId: 'project_id',
		name: 'name',
		sortOrder: 'sort_order',
		color: 'color'
	},
	user: { id: 'id', name: 'name' },
	testRun: {
		id: 'id',
		projectId: 'project_id',
		name: 'name',
		environment: 'environment',
		status: 'status',
		createdAt: 'created_at'
	},
	testExecution: {
		id: 'id',
		testRunId: 'test_run_id',
		testCaseVersionId: 'test_case_version_id',
		status: 'status'
	},
	projectMember: { projectId: 'project_id', userId: 'user_id' },
	testSuite: { id: 'id', projectId: 'project_id', name: 'name' },
	customField: {
		id: 'id',
		projectId: 'project_id',
		name: 'name',
		fieldType: 'field_type',
		options: 'options',
		sortOrder: 'sort_order'
	},
	savedFilter: {
		projectId: 'project_id',
		userId: 'user_id',
		filterType: 'filter_type',
		sortOrder: 'sort_order',
		name: 'name'
	},
	project: { id: 'id', selectedRunIds: 'selected_run_ids', columnSettings: 'column_settings' },
	issueLink: { testCaseId: 'test_case_id' },
	issueTrackerConfig: { id: 'id', projectId: 'project_id' }
}));
vi.mock('drizzle-orm', () => ({
	and: vi.fn((...args: unknown[]) => args),
	asc: vi.fn((a: unknown) => a),
	desc: vi.fn((a: unknown) => a),
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	inArray: vi.fn((a: unknown, b: unknown) => [a, b]),
	count: vi.fn(() => 'count'),
	sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
		as: vi.fn().mockReturnValue({ strings, values }),
		strings,
		values
	}))
}));
vi.mock('#lib/server/auth-utils.ts', () => ({
	requireAuth: vi.fn((locals: App.Locals) => {
		if (!locals.user) throw new Error('Authentication required');
		return locals.user;
	}),
	requireProjectRole: mockRequireProjectRole,
	parseId: vi.fn((raw: string | undefined) => Number(raw))
}));
vi.mock('#lib/server/queries.ts', () => ({
	loadProjectTags: vi.fn().mockResolvedValue([]),
	loadBatchTags: vi.fn().mockResolvedValue({}),
	loadBatchAssignees: vi.fn().mockResolvedValue({})
}));
vi.mock('#lib/server/test-case-filters.ts', () => ({
	applyExecutionStatusFilter: vi.fn((testCases: unknown[]) => testCases),
	buildTestCaseConditions: vi.fn(() => []),
	loadTestCaseExecutionMap: vi.fn().mockResolvedValue({}),
	parseTestCaseFilterParams: vi.fn((projectId: number, searchParams: URLSearchParams) => ({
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
		customFieldFilters: []
	}))
}));

const { actions, load } = await import('./+page.server');

const PARAMS = { projectId: '1' };
const MAX_TEST_CASE_QUICK_CREATE_FORM_BODY_SIZE = 16 * 1024;

function makeFormData(entries: Record<string, FormDataEntryValue>): FormData {
	const formData = new FormData();
	for (const [key, value] of Object.entries(entries)) {
		formData.set(key, value);
	}
	return formData;
}

function resolvedChain(result: unknown[]) {
	const chain = {
		from: vi.fn(() => chain),
		where: vi.fn(() => chain),
		values: vi.fn(() => chain),
		returning: vi.fn(() => chain),
		set: vi.fn(() => chain),
		then: (resolve: (value: unknown[]) => void) => Promise.resolve(result).then(resolve)
	};
	return chain;
}

describe('test cases page server actions', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockRequireProjectRole.mockResolvedValue({ role: 'QA' });
	});

	describe('quickCreate', () => {
		it('rejects oversized form bodies before creating a test case', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				headers: { 'content-length': String(MAX_TEST_CASE_QUICK_CREATE_FORM_BODY_SIZE + 1) },
				user: testUser,
				formData: makeFormData({ title: 'New case', priority: 'MEDIUM' })
			});

			await expect(actions.quickCreate(event)).rejects.toMatchObject({
				status: 413,
				body: { message: 'Test case quick create form body is too large' }
			});
			expect(mockDb.transaction).not.toHaveBeenCalled();
		});

		it.each([
			[{ title: new File(['New case'], 'title.txt'), priority: 'MEDIUM' }, 'Title is required'],
			[{ title: 'New case', priority: new File(['MEDIUM'], 'priority.txt') }, 'Invalid priority'],
			[
				{ title: 'New case', priority: 'MEDIUM', groupId: new File(['1'], 'group-id.txt') },
				'Invalid group ID'
			]
		])('rejects non-text field %# before creating a test case', async (form, message) => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				formData: makeFormData(form)
			});

			const result = await actions.quickCreate(event);

			expect(result).toMatchObject({ status: 400 });
			expect((result as { data: { error: string } }).data.error).toContain(message);
			expect(mockDb.transaction).not.toHaveBeenCalled();
		});

		it.each(['abc', '0', '-1', '+1', '01', '1.5', '1e3', ' 1', '1 '])(
			'rejects invalid groupId %s before creating a test case',
			async (groupId) => {
				const event = createMockEvent({
					method: 'POST',
					params: PARAMS,
					user: testUser,
					formData: makeFormData({ title: 'New case', priority: 'MEDIUM', groupId })
				});

				const result = await actions.quickCreate(event);

				expect(result).toMatchObject({ status: 400, data: { error: 'Invalid group ID' } });
				expect(mockDb.transaction).not.toHaveBeenCalled();
			}
		);

		it('throws when the test case insert returns no row', async () => {
			const txSelectChain = resolvedChain([{ maxKey: null }]);
			const txInsertChain = resolvedChain([]);
			const tx = {
				select: vi.fn(() => txSelectChain),
				insert: vi.fn(() => txInsertChain),
				update: vi.fn()
			};
			mockDb.transaction.mockImplementationOnce(async (fn) => fn(tx));
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				formData: makeFormData({ title: 'New case', priority: 'MEDIUM' })
			});

			await expect(actions.quickCreate(event)).rejects.toMatchObject({
				status: 500,
				body: { message: 'Failed to create test case' }
			});
			expect(tx.update).not.toHaveBeenCalled();
		});

		it('throws when the first version insert returns no row', async () => {
			const txSelectChain = resolvedChain([{ maxKey: null }]);
			const createdChain = resolvedChain([{ id: 12 }]);
			const versionChain = resolvedChain([]);
			const tx = {
				select: vi.fn(() => txSelectChain),
				insert: vi.fn().mockReturnValueOnce(createdChain).mockReturnValueOnce(versionChain),
				update: vi.fn()
			};
			mockDb.transaction.mockImplementationOnce(async (fn) => fn(tx));
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				user: testUser,
				formData: makeFormData({ title: 'New case', priority: 'MEDIUM' })
			});

			await expect(actions.quickCreate(event)).rejects.toMatchObject({
				status: 500,
				body: { message: 'Failed to create test case version' }
			});
			expect(tx.update).not.toHaveBeenCalled();
		});
	});
});

describe('test cases page server load', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('throws 404 when project disappears before persisting selected run ids', async () => {
		mockUpdateReturning(mockDb, []);

		await expect(
			load({
				params: PARAMS,
				url: new URL('http://localhost:5173/projects/1/test-cases?runIds=1'),
				parent: vi.fn().mockResolvedValue({}),
				cookies: {},
				locals: { user: testUser }
			} as never)
		).rejects.toMatchObject({ status: 404 });
	});
});
