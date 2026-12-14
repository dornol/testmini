import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockUpdateReturning } from '#lib/server/test-helpers/mock-db.ts';
import { createMockEvent } from '#lib/server/test-helpers/mock-event.ts';
import { testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();
const mockChangePassword = vi.fn();
const mockLogError = vi.fn();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	oidcProvider: {
		id: 'id',
		name: 'name',
		slug: 'slug',
		iconUrl: 'icon_url',
		displayOrder: 'display_order',
		enabled: 'enabled'
	},
	oidcAccount: {
		id: 'id',
		userId: 'user_id',
		providerId: 'provider_id',
		externalId: 'external_id',
		email: 'email',
		name: 'name'
	},
	userPreference: {
		userId: 'user_id'
	}
}));
vi.mock('#lib/server/db/auth.schema.ts', () => ({
	account: {
		id: 'id',
		userId: 'user_id',
		providerId: 'provider_id'
	},
	user: {
		id: 'id',
		name: 'name',
		email: 'email',
		createdAt: 'created_at'
	}
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b]),
	and: vi.fn((...args: unknown[]) => args),
	asc: vi.fn((a: unknown) => ['asc', a]),
	count: vi.fn(() => 'count')
}));
vi.mock('#lib/server/logger.ts', () => ({
	logger: { error: (...args: unknown[]) => mockLogError(...args) }
}));
vi.mock('#lib/server/auth-utils.ts', () => ({
	requireAuth: vi.fn().mockReturnValue(testUser)
}));
vi.mock('#lib/server/auth.ts', () => ({
	auth: {
		api: {
			changePassword: (...args: unknown[]) => mockChangePassword(...args)
		}
	}
}));

const { actions } = await import('./+page.server');
const MAX_PROFILE_FORM_BODY_SIZE = 16 * 1024;

function createFormData(accountId: string): FormData {
	const formData = new FormData();
	formData.set('accountId', accountId);
	return formData;
}

function createNameFormData(value: FormDataEntryValue): FormData {
	const formData = new FormData();
	formData.set('name', value);
	return formData;
}

function createPasswordFormData(values: {
	currentPassword?: FormDataEntryValue;
	newPassword?: FormDataEntryValue;
	confirmPassword?: FormDataEntryValue;
}): FormData {
	const formData = new FormData();
	if (values.currentPassword !== undefined) formData.set('currentPassword', values.currentPassword);
	if (values.newPassword !== undefined) formData.set('newPassword', values.newPassword);
	if (values.confirmPassword !== undefined) formData.set('confirmPassword', values.confirmPassword);
	return formData;
}

function chainWithResult(result: unknown[]) {
	const chain: Record<string, unknown> = {};
	for (const method of ['from', 'where', 'innerJoin', 'orderBy']) {
		chain[method] = vi.fn().mockReturnValue(chain);
	}
	chain.then = (resolve: (value: unknown[]) => void) => Promise.resolve(result).then(resolve);
	return chain;
}

function mockUnlinkTransaction(selectResults: unknown[][]) {
	let selectIndex = 0;
	const txDeleteWhere = vi.fn().mockResolvedValue(undefined);
	const txDelete = vi.fn(() => ({ where: txDeleteWhere }));
	const txSelect = vi.fn(() => chainWithResult(selectResults[selectIndex++]));
	mockDb.transaction.mockImplementationOnce(async (fn) =>
		fn({ select: txSelect, delete: txDelete })
	);
	return { txDeleteWhere, txDelete, txSelect };
}

describe('/account/profile +page.server', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('actions.updateName', () => {
		it('should reject oversized form bodies before updating', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createNameFormData('Updated Name'),
				headers: { 'content-length': String(MAX_PROFILE_FORM_BODY_SIZE + 1) },
				user: testUser
			});

			await expect(actions.updateName(event)).rejects.toMatchObject({
				status: 413,
				body: { message: 'Profile form body is too large' }
			});
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should update name on success', async () => {
			mockUpdateReturning(mockDb, [{ id: testUser.id }]);

			const event = createMockEvent({
				method: 'POST',
				formData: createNameFormData(' Updated Name '),
				user: testUser
			});

			const result = await actions.updateName(event);

			expect(result).toMatchObject({ nameSuccess: true });
			expect(mockDb.update).toHaveBeenCalled();
		});

		it('should reject file values for name before updating', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createNameFormData(new File(['content'], 'name.txt')),
				user: testUser
			});

			const result = await actions.updateName(event);

			expect(result).toMatchObject({
				status: 400,
				data: { error: 'Name is required (1-100 characters)' }
			});
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should reject control characters in name before updating', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createNameFormData('Valid\u0000Name'),
				user: testUser
			});

			const result = await actions.updateName(event);

			expect(result).toMatchObject({
				status: 400,
				data: { error: 'Name is required (1-100 characters)' }
			});
			expect(mockDb.update).not.toHaveBeenCalled();
		});

		it('should return 404 when user disappears before update', async () => {
			mockUpdateReturning(mockDb, []);

			const event = createMockEvent({
				method: 'POST',
				formData: createNameFormData('Updated Name'),
				user: testUser
			});

			const result = await actions.updateName(event);

			expect(result).toMatchObject({ status: 404, data: { error: 'User not found' } });
		});
	});

	describe('actions.changePassword', () => {
		it('should reject oversized form bodies before calling auth', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createPasswordFormData({
					currentPassword: 'current-password',
					newPassword: 'new-password',
					confirmPassword: 'new-password'
				}),
				headers: { 'content-length': String(MAX_PROFILE_FORM_BODY_SIZE + 1) },
				user: testUser
			});

			await expect(actions.changePassword(event)).rejects.toMatchObject({
				status: 413,
				body: { message: 'Profile form body is too large' }
			});
			expect(mockChangePassword).not.toHaveBeenCalled();
		});

		it('should reject file values for password fields before calling auth', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createPasswordFormData({
					currentPassword: new File(['content'], 'password.txt'),
					newPassword: 'new-password',
					confirmPassword: 'new-password'
				}),
				user: testUser
			});

			const result = await actions.changePassword(event);

			expect(result).toMatchObject({
				status: 400,
				data: { passwordError: 'All fields are required' }
			});
			expect(mockChangePassword).not.toHaveBeenCalled();
		});

		it('should reject oversized new passwords before calling auth', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createPasswordFormData({
					currentPassword: 'current-password',
					newPassword: 'x'.repeat(1025),
					confirmPassword: 'x'.repeat(1025)
				}),
				user: testUser
			});

			const result = await actions.changePassword(event);

			expect(result).toMatchObject({
				status: 400,
				data: { passwordError: 'Password must be 1024 characters or less' }
			});
			expect(mockChangePassword).not.toHaveBeenCalled();
		});
	});

	describe('actions.changePassword when Better Auth refuses', () => {
		/** What Better Auth throws: an APIError carries a numeric statusCode and body.code. */
		const refusal = (statusCode: number, code?: string) =>
			Object.assign(new Error(code ?? 'refused'), { statusCode, body: { code, message: code } });

		const attempt = async () =>
			actions.changePassword(
				createMockEvent({
					method: 'POST',
					formData: createPasswordFormData({
						currentPassword: 'current-password',
						newPassword: 'new-password',
						confirmPassword: 'new-password'
					}),
					user: testUser
				})
			);

		beforeEach(() => {
			mockChangePassword.mockReset();
			mockLogError.mockReset();
		});

		it('reports success', async () => {
			mockChangePassword.mockResolvedValue({});
			expect(await attempt()).toEqual({ passwordSuccess: true });
		});

		it('says the current password is wrong only when it is', async () => {
			mockChangePassword.mockRejectedValue(refusal(400, 'INVALID_PASSWORD'));
			expect(await attempt()).toMatchObject({
				status: 400,
				data: { passwordError: 'password_wrong' }
			});
		});

		it('reports a rate limit as one, not as a wrong password', async () => {
			mockChangePassword.mockRejectedValue(refusal(429, 'TOO_MANY_REQUESTS'));
			expect(await attempt()).toMatchObject({
				status: 429,
				data: { passwordError: 'password_rate_limited' }
			});
			expect(mockLogError).not.toHaveBeenCalled();
		});

		it('reports a server failure as one and logs it', async () => {
			const failure = new Error('connection refused');
			mockChangePassword.mockRejectedValue(failure);
			expect(await attempt()).toMatchObject({
				status: 500,
				data: { passwordError: 'password_server_error' }
			});
			expect(mockLogError).toHaveBeenCalledWith({ err: failure }, 'Password change failed');
		});

		it('treats a 5xx response from Better Auth as a server failure too', async () => {
			mockChangePassword.mockRejectedValue(refusal(500, 'FAILED_TO_UPDATE_USER'));
			expect(await attempt()).toMatchObject({
				status: 500,
				data: { passwordError: 'password_server_error' }
			});
		});

		it('keeps the length messages the form already maps to the new password field', async () => {
			mockChangePassword.mockRejectedValue(refusal(400, 'PASSWORD_TOO_SHORT'));
			expect(await attempt()).toMatchObject({
				data: { passwordError: 'Password must be at least 8 characters' }
			});
			mockChangePassword.mockRejectedValue(refusal(400, 'PASSWORD_TOO_LONG'));
			expect(await attempt()).toMatchObject({
				data: { passwordError: 'Password must be 1024 characters or less' }
			});
		});

		it('tells an account without a password apart', async () => {
			mockChangePassword.mockRejectedValue(refusal(400, 'CREDENTIAL_ACCOUNT_NOT_FOUND'));
			expect(await attempt()).toMatchObject({ data: { passwordError: 'password_unavailable' } });
		});

		it('falls back to a generic failure for any other client error', async () => {
			mockChangePassword.mockRejectedValue(refusal(403, 'SOMETHING_ELSE'));
			expect(await attempt()).toMatchObject({
				status: 400,
				data: { passwordError: 'password_failed' }
			});
		});

		it('does not break on a thrown value that is not an error object', async () => {
			mockChangePassword.mockRejectedValue(undefined);
			expect(await attempt()).toMatchObject({
				status: 500,
				data: { passwordError: 'password_server_error' }
			});
		});
	});

	describe('actions.unlink', () => {
		it('should reject invalid content-length before querying ownership', async () => {
			const event = createMockEvent({
				method: 'POST',
				formData: createFormData('7'),
				headers: { 'content-length': 'invalid' },
				user: testUser
			});

			await expect(actions.unlink(event)).rejects.toMatchObject({
				status: 400,
				body: { message: 'Invalid content-length header' }
			});
			expect(mockDb.select).not.toHaveBeenCalled();
			expect(mockDb.delete).not.toHaveBeenCalled();
		});

		it.each(['', '0', '-1', '+1', '01', '1.5', '1e3', ' 7', '7 ', 'Infinity', '9007199254740992'])(
			'should reject invalid accountId %s before querying ownership',
			async (accountId) => {
				const event = createMockEvent({
					method: 'POST',
					formData: createFormData(accountId),
					user: testUser
				});

				const result = await actions.unlink(event);

				expect(result).toMatchObject({ status: 400, data: { error: 'Invalid account ID' } });
				expect(mockDb.select).not.toHaveBeenCalled();
				expect(mockDb.delete).not.toHaveBeenCalled();
			}
		);

		it('should scope the unlink delete to the authenticated user', async () => {
			const { txDeleteWhere, txDelete, txSelect } = mockUnlinkTransaction([
				[{ id: 7 }],
				[{ count: 2 }],
				[]
			]);

			const event = createMockEvent({
				method: 'POST',
				formData: createFormData('7'),
				user: testUser
			});

			const result = await actions.unlink(event);

			expect(result).toEqual({ unlinkSuccess: true });
			expect(mockDb.transaction).toHaveBeenCalledTimes(1);
			expect(txSelect).toHaveBeenCalledTimes(3);
			expect(txDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 'id' }));
			expect(txDeleteWhere).toHaveBeenCalledWith(
				expect.arrayContaining([
					['id', 7],
					['user_id', testUser.id]
				])
			);
			expect(mockDb.delete).not.toHaveBeenCalled();
		});
	});
});
