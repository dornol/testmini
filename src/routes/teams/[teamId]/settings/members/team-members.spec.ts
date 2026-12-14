import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	createMockDb,
	mockDeleteReturning,
	mockInsertReturning,
	mockSelectResult,
	mockUpdateReturning
} from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser, adminUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

// Must add team and teamMember to query mock
mockDb.query.team = { findFirst: vi.fn() };
mockDb.query.teamMember = { findFirst: vi.fn() };

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	team: {
		id: 'id',
		name: 'name',
		description: 'description',
		createdBy: 'created_by',
		createdAt: 'created_at'
	},
	teamMember: {
		id: 'id',
		teamId: 'team_id',
		userId: 'user_id',
		role: 'role',
		joinedAt: 'joined_at'
	},
	user: { id: 'user.id', name: 'user.name', email: 'user.email', image: 'user.image' }
}));
vi.mock('drizzle-orm', () => ({
	and: vi.fn((...args: unknown[]) => args),
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	count: vi.fn(() => 'count_fn'),
	asc: vi.fn((a: unknown) => ['asc', a])
}));
vi.mock('#lib/server/auth-utils.ts', () => ({
	requireAuth: vi.fn((locals: App.Locals) => {
		if (!locals.user) throw new Error('Authentication required');
		return locals.user;
	}),
	isGlobalAdmin: vi.fn((user: { role?: string }) => user.role === 'admin'),
	parseId: vi.fn((raw: string) => Number(raw))
}));

const mockLoadTeamMembers = vi.fn();
vi.mock('#lib/server/queries.ts', () => ({
	loadTeamMembers: (...args: unknown[]) => mockLoadTeamMembers(...args)
}));

const { load, actions } = await import('./+page.server');
const MAX_TEAM_MEMBER_FORM_BODY_SIZE = 16 * 1024;

function createFormData(data: Record<string, string>): FormData {
	const fd = new FormData();
	for (const [key, value] of Object.entries(data)) {
		fd.append(key, value);
	}
	return fd;
}

const sampleMembers = [
	{
		id: 1,
		userId: 'user-1',
		role: 'OWNER',
		joinedAt: new Date(),
		userName: 'Test User',
		userEmail: 'test@example.com',
		userImage: null
	},
	{
		id: 2,
		userId: 'user-2',
		role: 'MEMBER',
		joinedAt: new Date(),
		userName: 'Another User',
		userEmail: 'another@example.com',
		userImage: null
	}
];

describe('/teams/[teamId]/settings/members', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Default: user is OWNER (passes requireTeamAdmin)
		mockDb.query.teamMember.findFirst.mockResolvedValue({
			id: 1,
			teamId: 5,
			userId: testUser.id,
			role: 'OWNER'
		});
	});

	describe('load', () => {
		it('should return team members', async () => {
			mockLoadTeamMembers.mockResolvedValue(sampleMembers);

			const event = createMockEvent({
				params: { teamId: '5' },
				user: testUser
			});
			const result = (await load(Object.assign(event, { parent: async () => ({}) }))) as Record<
				string,
				any
			>;

			expect(result.members).toEqual(sampleMembers);
			expect(mockLoadTeamMembers).toHaveBeenCalledWith(5);
		});

		it('should return addForm', async () => {
			mockLoadTeamMembers.mockResolvedValue([]);

			const event = createMockEvent({
				params: { teamId: '5' },
				user: testUser
			});
			const result = (await load(Object.assign(event, { parent: async () => ({}) }))) as Record<
				string,
				any
			>;

			expect(result).toHaveProperty('addForm');
			expect(result.addForm).toHaveProperty('valid');
		});
	});

	describe('actions.addMember', () => {
		it('should reject oversized form bodies before validating member data', async () => {
			mockDb.query.teamMember.findFirst.mockResolvedValueOnce({
				id: 1,
				teamId: 5,
				userId: testUser.id,
				role: 'OWNER'
			});

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ userId: 'user-3', role: 'MEMBER' }),
				headers: { 'content-length': String(MAX_TEAM_MEMBER_FORM_BODY_SIZE + 1) },
				params: { teamId: '5' },
				user: testUser
			});

			await expect(actions.addMember(event)).rejects.toMatchObject({
				status: 413,
				body: { message: 'Team member form body is too large' }
			});
			expect(mockDb.query.teamMember.findFirst).toHaveBeenCalledTimes(1);
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should add member with specified role', async () => {
			// Mock: user not already a member
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce(undefined); // existing check
			mockSelectResult(mockDb, [{ id: 'user-3' }]);
			mockInsertReturning(mockDb, [{ id: 3 }]);

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ userId: 'user-3', role: 'MEMBER' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.addMember(event);

			expect(mockDb.insert).toHaveBeenCalled();
			// Should return a message form
			expect(result).toBeDefined();
		});

		it('should return 500 when insert returns no created member', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce(undefined); // existing check
			mockSelectResult(mockDb, [{ id: 'user-3' }]);
			mockInsertReturning(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ userId: 'user-3', role: 'MEMBER' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.addMember(event);

			expect(result).toMatchObject({ status: 500, data: { error: 'Failed to add member' } });
		});

		it('should return 400 before insert when target user does not exist', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce(undefined); // existing check
			mockSelectResult(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ userId: 'missing-user', role: 'MEMBER' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.addMember(event);

			expect(result).toMatchObject({ status: 400 });
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject when user is already a member', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce({ id: 2, teamId: 5, userId: 'user-3', role: 'MEMBER' }); // existing

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ userId: 'user-3', role: 'MEMBER' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.addMember(event);
			// superforms message with status 400
			expect(result).toBeDefined();
		});

		it('should return 400 for missing userId', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ role: 'MEMBER' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.addMember(event);
			expect(result?.status).toBe(400);
		});

		it('should return 400 for invalid role', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ userId: 'user-3', role: 'SUPERADMIN' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.addMember(event);
			expect(result?.status).toBe(400);
		});
	});

	describe('actions.updateRole', () => {
		it('should reject invalid content-length before looking up target member', async () => {
			mockDb.query.teamMember.findFirst.mockResolvedValueOnce({
				id: 1,
				teamId: 5,
				userId: testUser.id,
				role: 'OWNER'
			});

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ memberId: '2', role: 'ADMIN' }),
				headers: { 'content-length': 'invalid' },
				params: { teamId: '5' },
				user: testUser
			});

			await expect(actions.updateRole(event)).rejects.toMatchObject({
				status: 400,
				body: { message: 'Invalid content-length header' }
			});
			expect(mockDb.query.teamMember.findFirst).toHaveBeenCalledTimes(1);
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should update member role', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce({ id: 2, teamId: 5, userId: 'user-2', role: 'MEMBER' }); // member lookup
			const updateChain = mockUpdateReturning(mockDb, [{ id: 2 }]);

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ memberId: '2', role: 'ADMIN' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.updateRole(event);

			expect(mockDb.update).toHaveBeenCalled();
			expect(updateChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 2],
					['team_id', 5]
				])
			);
			expect(result).toEqual({ success: true });
		});

		it('should return 404 when update affects no rows', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce({ id: 2, teamId: 5, userId: 'user-2', role: 'MEMBER' }); // member lookup
			mockUpdateReturning(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ memberId: '2', role: 'ADMIN' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.updateRole(event);

			expect(result).toMatchObject({ status: 404, data: { error: 'Member not found' } });
		});

		it('should return 400 for missing memberId', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ role: 'ADMIN' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.updateRole(event);
			expect(result?.status).toBe(400);
		});

		it('should return 400 for invalid memberId before looking up target member', async () => {
			for (const memberId of [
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
				mockDb.query.teamMember.findFirst.mockResolvedValueOnce({
					id: 1,
					teamId: 5,
					userId: testUser.id,
					role: 'OWNER'
				});

				const event = createMockEvent({
					method: 'POST',
					formData: createFormData({ memberId, role: 'ADMIN' }),
					params: { teamId: '5' },
					user: testUser
				});

				const result = await actions.updateRole(event);

				expect(result).toMatchObject({ status: 400, data: { error: 'Invalid memberId or role' } });
				expect(mockDb.query.teamMember.findFirst).toHaveBeenCalledTimes(1);
				expect(mockDb.update).not.toHaveBeenCalled();
			}
		});

		it('should return 400 for invalid role before looking up target member', async () => {
			mockDb.query.teamMember.findFirst.mockResolvedValueOnce({
				id: 1,
				teamId: 5,
				userId: testUser.id,
				role: 'OWNER'
			});

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ memberId: '2', role: 'SUPERADMIN' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.updateRole(event);

			expect(result).toMatchObject({ status: 400, data: { error: 'Invalid memberId or role' } });
			expect(mockDb.query.teamMember.findFirst).toHaveBeenCalledTimes(1);
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 404 when member not found', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce(undefined); // member not found

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ memberId: '999', role: 'ADMIN' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.updateRole(event);
			expect(result?.status).toBe(404);
		});

		it('should prevent demoting the last OWNER', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }); // member is OWNER

			// Mock count query: only 1 OWNER
			mockSelectResult(mockDb, [{ count: 1 }]);

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ memberId: '1', role: 'MEMBER' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.updateRole(event);
			expect(result?.status).toBe(400);
			expect(result?.data?.error).toContain('last team owner');
		});
	});

	describe('actions.removeMember', () => {
		it('should remove member', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce({ id: 2, teamId: 5, userId: 'user-2', role: 'MEMBER' }); // member to remove
			const deleteChain = mockDeleteReturning(mockDb, [{ id: 2 }]);

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ memberId: '2' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.removeMember(event);

			expect(mockDb.delete).toHaveBeenCalled();
			expect(deleteChain.where).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 2],
					['team_id', 5]
				])
			);
			expect(result).toEqual({ success: true });
		});

		it('should return 404 when delete affects no rows', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce({ id: 2, teamId: 5, userId: 'user-2', role: 'MEMBER' }); // member to remove
			mockDeleteReturning(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ memberId: '2' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.removeMember(event);

			expect(result).toMatchObject({ status: 404, data: { error: 'Member not found' } });
		});

		it('should return 400 for missing memberId', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({}),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.removeMember(event);
			expect(result?.status).toBe(400);
		});

		it('should return 400 for invalid memberId before looking up target member', async () => {
			for (const memberId of [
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
				mockDb.query.teamMember.findFirst.mockResolvedValueOnce({
					id: 1,
					teamId: 5,
					userId: testUser.id,
					role: 'OWNER'
				});

				const event = createMockEvent({
					method: 'POST',
					formData: createFormData({ memberId }),
					params: { teamId: '5' },
					user: testUser
				});

				const result = await actions.removeMember(event);

				expect(result).toMatchObject({ status: 400, data: { error: 'Invalid memberId' } });
				expect(mockDb.query.teamMember.findFirst).toHaveBeenCalledTimes(1);
				expect(mockDb.delete).not.toHaveBeenCalled();
			}
		});

		it('should return 404 when member not found', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce(undefined); // not found

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ memberId: '999' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.removeMember(event);
			expect(result?.status).toBe(404);
		});

		it('should prevent removing the last OWNER', async () => {
			mockDb.query.teamMember.findFirst
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }) // requireTeamAdmin
				.mockResolvedValueOnce({ id: 1, teamId: 5, userId: testUser.id, role: 'OWNER' }); // member is OWNER

			// Mock count query: only 1 OWNER
			mockSelectResult(mockDb, [{ count: 1 }]);

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData({ memberId: '1' }),
				params: { teamId: '5' },
				user: testUser
			});

			const result = await actions.removeMember(event);
			expect(result?.status).toBe(400);
			expect(result?.data?.error).toContain('last team owner');
		});
	});
});
