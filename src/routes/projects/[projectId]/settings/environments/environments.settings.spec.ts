import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockSelectResult } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	environmentConfig: {
		id: 'id',
		projectId: 'project_id',
		name: 'name',
		color: 'color',
		position: 'position',
		isDefault: 'is_default',
		baseUrl: 'base_url',
		credentials: 'credentials',
		memo: 'memo',
		createdAt: 'created_at',
		createdBy: 'created_by'
	},
	testRun: {
		id: 'id',
		projectId: 'project_id',
		environment: 'environment'
	}
}));
vi.mock('drizzle-orm', () => ({
	and: vi.fn((...args: unknown[]) => args),
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	inArray: vi.fn((a: unknown, b: unknown) => ['inArray', a, b]),
	asc: vi.fn((a: unknown) => a)
}));
vi.mock('#lib/server/auth-utils.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/auth-utils.ts')>(
		'#lib/server/auth-utils.ts'
	);
	return {
		...actual,
		requireProjectRole: vi.fn().mockResolvedValue({ role: 'PROJECT_ADMIN' })
	};
});

const { load, actions } = await import('./+page.server');
const authUtils = await import('#lib/server/auth-utils.ts');

const PARAMS = { projectId: '1' };
const MAX_ENVIRONMENT_FORM_BODY_SIZE = 16 * 1024;

const sampleEnvironments = [
	{
		id: 1,
		projectId: 1,
		name: 'Development',
		color: '#3b82f6',
		position: 0,
		isDefault: true,
		baseUrl: 'http://dev.example.com',
		credentials: 'dev@test.com / dev123',
		memo: 'Local dev server',
		createdBy: 'user-1',
		createdAt: new Date('2025-01-01')
	},
	{
		id: 2,
		projectId: 1,
		name: 'Staging',
		color: '#f97316',
		position: 1,
		isDefault: false,
		baseUrl: null,
		credentials: null,
		memo: null,
		createdBy: 'user-1',
		createdAt: new Date('2025-01-01')
	},
	{
		id: 3,
		projectId: 1,
		name: 'Production',
		color: '#ef4444',
		position: 2,
		isDefault: false,
		baseUrl: 'https://prod.example.com',
		credentials: null,
		memo: 'VPN required',
		createdBy: 'user-1',
		createdAt: new Date('2025-01-01')
	}
];

function makeFormData(entries: Record<string, FormDataEntryValue>): FormData {
	const fd = new FormData();
	for (const [key, value] of Object.entries(entries)) {
		fd.set(key, value);
	}
	return fd;
}

function createTxUpdateChain() {
	const updateChain = {
		set: vi.fn().mockReturnThis(),
		where: vi.fn().mockReturnThis()
	};
	const tx = {
		update: vi.fn().mockReturnValue(updateChain),
		insert: vi.fn()
	};
	return { tx, updateChain };
}

describe('environments settings page server', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'PROJECT_ADMIN' });
		// Reset query mock
		if (!mockDb.query.environmentConfig) {
			mockDb.query.environmentConfig = { findFirst: vi.fn() };
		}
	});

	describe('load', () => {
		it('should return environments ordered by position', async () => {
			mockSelectResult(mockDb, sampleEnvironments);

			const result = (await load({ params: PARAMS } as never)) as Record<string, unknown>;

			expect(result.environments).toEqual(sampleEnvironments);
			expect(mockDb.select).toHaveBeenCalled();
		});

		it('should return empty array when no environments exist', async () => {
			mockSelectResult(mockDb, []);

			const result = (await load({ params: PARAMS } as never)) as Record<string, unknown>;

			expect(result.environments).toEqual([]);
		});
	});

	describe('actions.create', () => {
		it('rejects oversized form bodies before querying duplicates', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				headers: { 'content-length': String(MAX_ENVIRONMENT_FORM_BODY_SIZE + 1) },
				formData: makeFormData({ name: 'QA', color: '#10b981', isDefault: 'false' }),
				user: testUser
			});

			await expect(actions.create(event)).rejects.toMatchObject({
				status: 413,
				body: { message: 'Environment form body is too large' }
			});
			expect(mockDb.query.environmentConfig.findFirst).not.toHaveBeenCalled();
			expect(mockDb.transaction).not.toHaveBeenCalled();
		});

		it.each([
			[{ name: new File(['QA'], 'name.txt'), color: '#10b981', isDefault: 'false' }],
			[{ name: 'QA', color: new File(['#10b981'], 'color.txt'), isDefault: 'false' }],
			[{ name: 'QA', color: '#10b981', isDefault: 'false', baseUrl: new File([], 'url.txt') }],
			[
				{
					name: 'QA',
					color: '#10b981',
					isDefault: 'false',
					credentials: new File([], 'credentials.txt')
				}
			],
			[{ name: 'QA', color: '#10b981', isDefault: 'false', memo: new File([], 'memo.txt') }]
		])('rejects non-text environment field %# before querying duplicates', async (form) => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData(form),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toMatchObject({ status: 400 });
			expect(mockDb.query.environmentConfig.findFirst).not.toHaveBeenCalled();
			expect(mockDb.transaction).not.toHaveBeenCalled();
		});

		it('should create an environment successfully', async () => {
			// No duplicate found
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(null);
			// Existing positions
			mockSelectResult(mockDb, [{ position: 0 }, { position: 1 }]);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ name: 'QA', color: '#10b981', isDefault: 'false' }),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toEqual({ created: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should reject duplicate environment name', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(sampleEnvironments[0]);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ name: 'Development', color: '#3b82f6', isDefault: 'false' }),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toBeDefined();
			const data = (result as { status: number; data: Record<string, unknown> }).data;
			expect(data.duplicate).toBe(true);
		});

		it('should reject empty name', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ name: '', color: '#ff0000', isDefault: 'false' }),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toBeDefined();
			const data = (result as { status: number; data: Record<string, unknown> }).data;
			expect(data.errors).toBeDefined();
		});

		it('should auto-calculate position from existing environments', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(null);
			// Existing positions: 0, 1, 2 => new should be 3
			mockSelectResult(mockDb, [{ position: 0 }, { position: 1 }, { position: 2 }]);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ name: 'QA', color: '#10b981', isDefault: 'false' }),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toEqual({ created: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should set position to 0 when no environments exist', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(null);
			mockSelectResult(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ name: 'Development', color: '#3b82f6', isDefault: 'false' }),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toEqual({ created: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should reject invalid color format', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ name: 'QA', color: 'invalid', isDefault: 'false' }),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toBeDefined();
			const data = (result as { status: number; data: Record<string, unknown> }).data;
			expect(data.errors).toBeDefined();
		});
	});

	describe('actions.update', () => {
		it('rejects invalid content-length before querying existing environment', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				headers: { 'content-length': 'invalid' },
				formData: makeFormData({
					environmentId: '1',
					name: 'Development',
					color: '#3b82f6',
					isDefault: 'false'
				}),
				user: testUser
			});

			await expect(actions.update(event)).rejects.toMatchObject({
				status: 400,
				body: { message: 'Invalid content-length header' }
			});
			expect(mockDb.query.environmentConfig.findFirst).not.toHaveBeenCalled();
			expect(mockDb.transaction).not.toHaveBeenCalled();
		});

		it.each([
			[{ environmentId: '1', name: new File(['QA'], 'name.txt'), color: '#10b981' }],
			[{ environmentId: '1', name: 'QA', color: new File(['#10b981'], 'color.txt') }],
			[{ environmentId: '1', name: 'QA', color: '#10b981', baseUrl: new File([], 'url.txt') }],
			[
				{
					environmentId: '1',
					name: 'QA',
					color: '#10b981',
					credentials: new File([], 'credentials.txt')
				}
			],
			[{ environmentId: '1', name: 'QA', color: '#10b981', memo: new File([], 'memo.txt') }]
		])(
			'rejects non-text environment update field %# before querying existing environment',
			async (form) => {
				const event = createMockEvent({
					method: 'POST',
					params: PARAMS,
					formData: makeFormData(form),
					user: testUser
				});

				const result = await actions.update(event);

				expect(result).toMatchObject({ status: 400 });
				expect(mockDb.query.environmentConfig.findFirst).not.toHaveBeenCalled();
				expect(mockDb.transaction).not.toHaveBeenCalled();
			}
		);

		it('should update an environment successfully', async () => {
			// findFirst for existing check
			mockDb.query.environmentConfig.findFirst
				.mockResolvedValueOnce(sampleEnvironments[0]) // existing
				.mockResolvedValueOnce(null); // no duplicate

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '1',
					name: 'Dev Updated',
					color: '#0000ff',
					isDefault: 'false'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toEqual({ updated: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('scopes environment updates to the current project', async () => {
			mockDb.query.environmentConfig.findFirst
				.mockResolvedValueOnce(sampleEnvironments[0])
				.mockResolvedValueOnce(null);
			const { tx, updateChain } = createTxUpdateChain();
			mockDb.transaction.mockImplementationOnce(async (fn) => fn(tx));

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '1',
					name: 'Development',
					color: '#3b82f6',
					isDefault: 'false'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toEqual({ updated: true });
			expect(updateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 1],
					['project_id', 1]
				])
			);
		});

		it('should cascade name change to testRun', async () => {
			mockDb.query.environmentConfig.findFirst
				.mockResolvedValueOnce({ ...sampleEnvironments[0], name: 'OldName' }) // existing with old name
				.mockResolvedValueOnce(null); // no duplicate

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '1',
					name: 'NewName',
					color: '#3b82f6',
					isDefault: 'false'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toEqual({ updated: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should reject duplicate name on update', async () => {
			mockDb.query.environmentConfig.findFirst
				.mockResolvedValueOnce(sampleEnvironments[0]) // existing (id=1)
				.mockResolvedValueOnce({ ...sampleEnvironments[1], name: 'Staging' }); // duplicate found (id=2)

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '1',
					name: 'Staging',
					color: '#3b82f6',
					isDefault: 'false'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toBeDefined();
			const data = (result as { status: number; data: Record<string, unknown> }).data;
			expect(data.duplicate).toBe(true);
		});

		it('should return 404 when environment not found', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValueOnce(null);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '999',
					name: 'NotFound',
					color: '#000000',
					isDefault: 'false'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toBeDefined();
			const status = (result as { status: number }).status;
			expect(status).toBe(404);
		});

		it('should return 404 when environment belongs to different project', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValueOnce({
				...sampleEnvironments[0],
				projectId: 999 // different project
			});

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '1',
					name: 'Dev',
					color: '#000000',
					isDefault: 'false'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toBeDefined();
			const status = (result as { status: number }).status;
			expect(status).toBe(404);
		});

		it('should reject invalid schema input', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '1',
					name: '',
					color: '#ff0000',
					isDefault: 'false'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toBeDefined();
			const data = (result as { status: number; data: Record<string, unknown> }).data;
			expect(data.errors).toBeDefined();
		});

		it('should reject invalid environmentId before querying existing environment', async () => {
			for (const environmentId of [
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
			]) {
				vi.clearAllMocks();
				vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'PROJECT_ADMIN' });
				const event = createMockEvent({
					method: 'POST',
					params: PARAMS,
					formData: makeFormData({
						environmentId,
						name: 'Development',
						color: '#3b82f6',
						isDefault: 'false'
					}),
					user: testUser
				});

				const result = await actions.update(event);

				expect(result).toMatchObject({ status: 400 });
				expect(mockDb.query.environmentConfig.findFirst).not.toHaveBeenCalled();
				expect(mockDb.transaction).not.toHaveBeenCalled();
			}
		});
	});

	describe('actions.create (edge cases)', () => {
		it('should create with isDefault=true successfully', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(null);
			mockSelectResult(mockDb, [{ position: 0 }]);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ name: 'Primary', color: '#10b981', isDefault: 'true' }),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toEqual({ created: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should accept color with lowercase hex', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(null);
			mockSelectResult(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ name: 'QA', color: '#abcdef', isDefault: 'false' }),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toEqual({ created: true });
		});
	});

	describe('actions.update (edge cases)', () => {
		it('should update only color without triggering name cascade', async () => {
			mockDb.query.environmentConfig.findFirst
				.mockResolvedValueOnce(sampleEnvironments[0]) // existing
				.mockResolvedValueOnce(null); // no duplicate

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '1',
					name: 'Development', // same name as existing
					color: '#00ff00', // different color
					isDefault: 'false'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toEqual({ updated: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should update isDefault to true', async () => {
			mockDb.query.environmentConfig.findFirst
				.mockResolvedValueOnce(sampleEnvironments[1]) // existing (Staging)
				.mockResolvedValueOnce(null); // no duplicate

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '2',
					name: 'Staging',
					color: '#f97316',
					isDefault: 'true'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toEqual({ updated: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});
	});

	describe('actions.delete', () => {
		it('should delete an environment successfully', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(sampleEnvironments[1]);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ environmentId: '2' }),
				user: testUser
			});

			const result = await actions.delete(event);

			expect(result).toEqual({ deleted: true });
			expect(mockDb.delete).toHaveBeenCalled();
			expect(mockDb._chains.delete.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 2],
					['project_id', 1]
				])
			);
		});

		it('should return 400 when environmentId is missing', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({}),
				user: testUser
			});

			const result = await actions.delete(event);

			expect(result).toBeDefined();
			const status = (result as { status: number }).status;
			expect(status).toBe(400);
		});

		it('should return 400 for invalid environmentId before querying existing environment', async () => {
			for (const environmentId of [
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
			]) {
				vi.clearAllMocks();
				vi.mocked(authUtils.requireProjectRole).mockResolvedValue({ role: 'PROJECT_ADMIN' });
				const event = createMockEvent({
					method: 'POST',
					params: PARAMS,
					formData: makeFormData({ environmentId }),
					user: testUser
				});

				const result = await actions.delete(event);

				expect(result).toMatchObject({ status: 400, data: { error: 'Invalid environmentId' } });
				expect(mockDb.query.environmentConfig.findFirst).not.toHaveBeenCalled();
				expect(mockDb.delete).not.toHaveBeenCalled();
			}
		});

		it('should return 404 when environment not found', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(null);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ environmentId: '999' }),
				user: testUser
			});

			const result = await actions.delete(event);

			expect(result).toBeDefined();
			const status = (result as { status: number }).status;
			expect(status).toBe(404);
		});

		it('should return 404 when environment belongs to different project', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue({
				...sampleEnvironments[0],
				projectId: 999
			});

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ environmentId: '1' }),
				user: testUser
			});

			const result = await actions.delete(event);

			expect(result).toBeDefined();
			const status = (result as { status: number }).status;
			expect(status).toBe(404);
		});

		it('should delete even when test runs reference the environment', async () => {
			// The current code does not check for test run references before deleting
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(sampleEnvironments[2]);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ environmentId: '3' }),
				user: testUser
			});

			const result = await actions.delete(event);

			expect(result).toEqual({ deleted: true });
			expect(mockDb.delete).toHaveBeenCalled();
		});
	});

	describe('actions.create (detail fields)', () => {
		it('should create an environment with baseUrl, credentials, and memo', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(null);
			mockSelectResult(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					name: 'QA',
					color: '#10b981',
					isDefault: 'false',
					baseUrl: 'https://qa.example.com',
					credentials: 'qa@test.com / pass123',
					memo: 'Resets daily at 9am'
				}),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toEqual({ created: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should create an environment with empty detail fields', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(null);
			mockSelectResult(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					name: 'QA',
					color: '#10b981',
					isDefault: 'false',
					baseUrl: '',
					credentials: '',
					memo: ''
				}),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toEqual({ created: true });
		});

		it('should create an environment without detail fields (backwards compat)', async () => {
			mockDb.query.environmentConfig.findFirst.mockResolvedValue(null);
			mockSelectResult(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					name: 'QA',
					color: '#10b981',
					isDefault: 'false'
				}),
				user: testUser
			});

			const result = await actions.create(event);

			expect(result).toEqual({ created: true });
		});
	});

	describe('actions.update (detail fields)', () => {
		it('should update detail fields successfully', async () => {
			mockDb.query.environmentConfig.findFirst
				.mockResolvedValueOnce(sampleEnvironments[0])
				.mockResolvedValueOnce(null);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '1',
					name: 'Development',
					color: '#3b82f6',
					isDefault: 'true',
					baseUrl: 'https://new-dev.example.com',
					credentials: 'newadmin@test.com / newpass',
					memo: 'Updated memo'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toEqual({ updated: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should clear detail fields when empty strings are provided', async () => {
			mockDb.query.environmentConfig.findFirst
				.mockResolvedValueOnce(sampleEnvironments[0])
				.mockResolvedValueOnce(null);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '1',
					name: 'Development',
					color: '#3b82f6',
					isDefault: 'true',
					baseUrl: '',
					credentials: '',
					memo: ''
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toEqual({ updated: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should update only memo while keeping other detail fields', async () => {
			mockDb.query.environmentConfig.findFirst
				.mockResolvedValueOnce(sampleEnvironments[2])
				.mockResolvedValueOnce(null);

			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({
					environmentId: '3',
					name: 'Production',
					color: '#ef4444',
					isDefault: 'false',
					baseUrl: 'https://prod.example.com',
					credentials: '',
					memo: 'VPN required, contact IT for access'
				}),
				user: testUser
			});

			const result = await actions.update(event);

			expect(result).toEqual({ updated: true });
		});
	});

	describe('actions.reorder', () => {
		it('should reorder environments successfully', async () => {
			mockSelectResult(mockDb, [{ id: 3 }, { id: 1 }, { id: 2 }]);
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ order: JSON.stringify([3, 1, 2]) }),
				user: testUser
			});

			const result = await actions.reorder(event);

			expect(result).toEqual({ reordered: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should succeed with empty order array', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ order: JSON.stringify([]) }),
				user: testUser
			});

			const result = await actions.reorder(event);

			expect(result).toEqual({ reordered: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should succeed with single item order', async () => {
			mockSelectResult(mockDb, [{ id: 5 }]);
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ order: JSON.stringify([5]) }),
				user: testUser
			});

			const result = await actions.reorder(event);

			expect(result).toEqual({ reordered: true });
			expect(mockDb.transaction).toHaveBeenCalled();
		});

		it('should reject reorder when environments are outside the current project', async () => {
			mockSelectResult(mockDb, [{ id: 3 }, { id: 1 }]);
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ order: JSON.stringify([3, 1, 999]) }),
				user: testUser
			});

			const result = await actions.reorder(event);

			expect(result).toMatchObject({
				status: 400,
				data: { error: 'Some environments do not belong to this project' }
			});
			expect(mockDb.transaction).not.toHaveBeenCalled();
		});

		it('should return 400 for invalid order JSON', async () => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ order: 'not-json' }),
				user: testUser
			});

			const result = await actions.reorder(event);

			expect(result).toBeDefined();
			const status = (result as { status: number }).status;
			expect(status).toBe(400);
		});

		it.each([
			[JSON.stringify({ order: [1, 2] })],
			[JSON.stringify(['1', 2])],
			[JSON.stringify([0, 1])],
			[JSON.stringify([-1, 1])],
			[JSON.stringify([1.5, 2])],
			[JSON.stringify([1, 1])],
			[JSON.stringify([Number.MAX_SAFE_INTEGER + 1])],
			[JSON.stringify(Array.from({ length: 501 }, (_, index) => index + 1))]
		])('should reject invalid environment order %s before updating', async (order) => {
			const event = createMockEvent({
				method: 'POST',
				params: PARAMS,
				formData: makeFormData({ order }),
				user: testUser
			});

			const result = await actions.reorder(event);

			expect(result).toMatchObject({ status: 400, data: { error: 'Invalid order data' } });
			expect(mockDb.transaction).not.toHaveBeenCalled();
		});
	});
});
