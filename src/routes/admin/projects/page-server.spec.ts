import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	createMockDb,
	mockSelectResult,
	mockUpdateReturning
} from '#lib/server/test-helpers/mock-db.ts';
import { adminUser, testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: vi.fn((c: unknown) => c) }));
vi.mock('#lib/server/db/schema.ts', () => ({
	project: {
		id: 'id',
		name: 'name',
		active: 'active',
		createdAt: 'created_at'
	},
	projectMember: {
		projectId: 'project_id'
	}
}));
vi.mock('drizzle-orm', () => {
	const sqlTag = (...args: unknown[]) => {
		const result = ['sql', ...args];
		(result as unknown as Record<string, unknown>).as = vi.fn().mockReturnValue(result);
		return result;
	};
	sqlTag.raw = vi.fn((s: string) => s);
	return {
		eq: vi.fn((a: unknown, b: unknown) => [a, b]),
		ilike: vi.fn((a: unknown, b: unknown) => ['ilike', a, b]),
		count: vi.fn(() => 'count'),
		desc: vi.fn((a: unknown) => ['desc', a]),
		sql: sqlTag
	};
});

const { actions, load } = await import('./+page.server');
const MAX_ADMIN_PROJECT_FORM_BODY_SIZE = 16 * 1024;

function createFormData(entries: Record<string, string>): FormData {
	const fd = new FormData();
	for (const [k, v] of Object.entries(entries)) {
		fd.set(k, v);
	}
	return fd;
}

function createActionEvent(
	user: NonNullable<App.Locals['user']> | null,
	formEntries: Record<string, string>,
	headers?: HeadersInit
) {
	const formData = createFormData(formEntries);
	const requestHeaders = new Headers(headers);
	return {
		request: {
			headers: requestHeaders,
			formData: () => Promise.resolve(formData)
		},
		locals: {
			user: user ?? undefined,
			session: user ? { id: 'session-1' } : undefined,
			requestId: 'test-req'
		},
		url: new URL('http://localhost:5173/admin/projects')
	} as never;
}

describe('admin/projects +page.server', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('load', () => {
		it('should return projects with default pagination', async () => {
			const url = new URL('http://localhost:5173/admin/projects');
			mockSelectResult(mockDb, [{ count: 3 }]);

			const result = (await load({ url } as never)) as Record<string, unknown>;
			expect(result.projects).toBeDefined();
			expect(result.search).toBe('');
			expect(result.showInactive).toBe(false);
			expect(result.pagination).toMatchObject({
				page: 1,
				limit: 20,
				total: 3,
				totalPages: 1
			});
		});

		it('should apply search filter', async () => {
			const url = new URL('http://localhost:5173/admin/projects?search=alpha');
			mockSelectResult(mockDb, [{ count: 1 }]);

			const result = (await load({ url } as never)) as Record<string, unknown>;
			expect(result.search).toBe('alpha');
			expect(mockDb.select).toHaveBeenCalled();
		});

		it('should show inactive when param is set', async () => {
			const url = new URL('http://localhost:5173/admin/projects?inactive=true');
			mockSelectResult(mockDb, [{ count: 5 }]);

			const result = (await load({ url } as never)) as Record<string, unknown>;
			expect(result.showInactive).toBe(true);
		});

		it('should handle page parameter', async () => {
			const url = new URL('http://localhost:5173/admin/projects?page=2');
			mockSelectResult(mockDb, [{ count: 40 }]);

			const result = (await load({ url } as never)) as Record<string, unknown>;
			expect((result.pagination as Record<string, unknown>).page).toBe(2);
			expect((result.pagination as Record<string, unknown>).totalPages).toBe(2);
		});

		it.each(['Infinity', '1.5', '9007199254740992'])(
			'should fall back to page 1 for unsafe page value %s',
			async (page) => {
				const url = new URL(`http://localhost:5173/admin/projects?page=${page}`);
				mockSelectResult(mockDb, [{ count: 0 }]);

				const result = (await load({ url } as never)) as Record<string, unknown>;
				expect((result.pagination as Record<string, unknown>).page).toBe(1);
			}
		);
	});

	describe('toggleActive', () => {
		it('should reject oversized form bodies before querying project', async () => {
			const event = createActionEvent(
				adminUser,
				{ projectId: '1', active: 'true' },
				{ 'content-length': String(MAX_ADMIN_PROJECT_FORM_BODY_SIZE + 1) }
			);

			await expect(actions.toggleActive(event)).rejects.toMatchObject({
				status: 413,
				body: { message: 'Admin project form body is too large' }
			});
			expect(mockDb.query.project.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject invalid content-length before querying project', async () => {
			const event = createActionEvent(
				adminUser,
				{ projectId: '1', active: 'true' },
				{ 'content-length': 'invalid' }
			);

			await expect(actions.toggleActive(event)).rejects.toMatchObject({
				status: 400,
				body: { message: 'Invalid content-length header' }
			});
			expect(mockDb.query.project.findFirst).not.toHaveBeenCalled();
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 403 for non-admin users', async () => {
			const event = createActionEvent(testUser, { projectId: '1', active: 'false' });
			const result = await actions.toggleActive(event);
			expect(result).toMatchObject({ status: 403, data: { error: 'Admin access required' } });
		});

		it('should return 401 when not authenticated', async () => {
			const event = createActionEvent(null, { projectId: '1', active: 'false' });
			await expect(actions.toggleActive(event)).rejects.toThrow();
		});

		it.each([
			'abc',
			'',
			'0',
			'-1',
			'+1',
			'01',
			'1.5',
			'1e3',
			' 1',
			'1 ',
			'Infinity',
			'9007199254740992'
		])('should return 400 for invalid projectId %s', async (projectId) => {
			const event = createActionEvent(adminUser, { projectId, active: 'true' });
			const result = await actions.toggleActive(event);
			expect(result).toMatchObject({ status: 400, data: { error: 'Invalid project ID' } });
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 404 when project does not exist', async () => {
			mockDb.query.project.findFirst.mockResolvedValue(null);

			const event = createActionEvent(adminUser, { projectId: '99', active: 'true' });
			const result = await actions.toggleActive(event);

			expect(result).toMatchObject({ status: 404, data: { error: 'Project not found' } });
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should toggle active status on success', async () => {
			mockDb.query.project.findFirst.mockResolvedValue({ id: 1 });
			mockUpdateReturning(mockDb, [{ id: 1 }]);

			const event = createActionEvent(adminUser, { projectId: '1', active: 'true' });
			const result = await actions.toggleActive(event);
			expect(result).toMatchObject({ success: true });
			expect(mockDb.update).toHaveBeenCalled();
		});

		it('should return 404 when project disappears before update', async () => {
			mockDb.query.project.findFirst.mockResolvedValue({ id: 1 });
			mockUpdateReturning(mockDb, []);

			const event = createActionEvent(adminUser, { projectId: '1', active: 'true' });
			const result = await actions.toggleActive(event);

			expect(result).toMatchObject({ status: 404, data: { error: 'Project not found' } });
		});
	});
});
