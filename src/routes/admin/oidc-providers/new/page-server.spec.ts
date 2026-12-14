import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockSelectResult } from '#lib/server/test-helpers/mock-db.ts';
import { adminUser, testUser } from '#lib/server/test-helpers/fixtures.ts';

const mockDb = createMockDb();

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	oidcProvider: {
		id: 'id',
		slug: 'slug'
	}
}));
vi.mock('drizzle-orm', () => ({
	eq: vi.fn((a: unknown, b: unknown) => [a, b])
}));
vi.mock('#lib/server/crypto.ts', () => ({
	encrypt: vi.fn((s: string) => `encrypted:${s}`)
}));
const mockValidateOidcProviderUrls = vi.hoisted(() => vi.fn());
const mockValidateOidcProviderFields = vi.hoisted(() => vi.fn());
vi.mock('#lib/server/oidc-provider-validation.ts', () => ({
	validateOidcProviderFields: mockValidateOidcProviderFields,
	validateOidcProviderUrls: mockValidateOidcProviderUrls
}));

const { actions } = await import('./+page.server');
const MAX_OIDC_PROVIDER_FORM_BODY_SIZE = 16 * 1024;

function createFormData(entries: Record<string, FormDataEntryValue>): FormData {
	const fd = new FormData();
	for (const [k, v] of Object.entries(entries)) {
		fd.set(k, v);
	}
	return fd;
}

const validProviderData = {
	name: 'Google',
	slug: 'google',
	providerType: 'OIDC',
	clientId: 'client-123',
	clientSecret: 'secret-456',
	authorizationUrl: 'https://accounts.google.com/o/oauth2/auth',
	tokenUrl: 'https://oauth2.googleapis.com/token',
	scopes: 'openid profile email'
};

function createActionEvent(
	user: NonNullable<App.Locals['user']> | null,
	formEntries: Record<string, FormDataEntryValue>,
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
		url: new URL('http://localhost:5173/admin/oidc-providers/new')
	} as never;
}

describe('admin/oidc-providers/new +page.server', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockValidateOidcProviderFields.mockImplementation(async (input) => {
			if (
				!input.name?.trim() ||
				!input.slug?.trim() ||
				!input.clientId?.trim() ||
				!input.clientSecret?.trim() ||
				!input.scopes?.trim()
			) {
				return { ok: false, error: 'Missing required fields' };
			}
			if (!/^[a-z0-9-]+$/.test(input.slug.trim())) {
				return {
					ok: false,
					error: 'Slug must contain only lowercase letters, numbers, and hyphens'
				};
			}
			return {
				ok: true,
				fields: {
					name: input.name.trim(),
					slug: input.slug.trim(),
					providerType: 'OIDC',
					clientId: input.clientId.trim(),
					clientSecret: input.clientSecret.trim(),
					scopes: input.scopes.trim(),
					iconUrl: input.iconUrl?.trim() || null
				}
			};
		});
		mockValidateOidcProviderUrls.mockResolvedValue(null);
	});

	describe('create action', () => {
		it('should reject oversized form bodies before validating fields', async () => {
			const event = createActionEvent(adminUser, validProviderData, {
				'content-length': String(MAX_OIDC_PROVIDER_FORM_BODY_SIZE + 1)
			});

			await expect(actions.create(event)).rejects.toMatchObject({
				status: 413,
				body: { message: 'OIDC provider form body is too large' }
			});
			expect(mockValidateOidcProviderFields).not.toHaveBeenCalled();
			expect(mockDb.select).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 403 for non-admin users', async () => {
			const event = createActionEvent(testUser, validProviderData);
			const result = await actions.create(event);
			expect(result).toMatchObject({ status: 403, data: { error: 'Admin access required' } });
		});

		it('should return 401 when not authenticated', async () => {
			const event = createActionEvent(null, validProviderData);
			await expect(actions.create(event)).rejects.toThrow();
		});

		it('should return 400 when required fields are missing', async () => {
			const event = createActionEvent(adminUser, { name: 'Google' });
			const result = await actions.create(event);
			expect(result).toMatchObject({ status: 400, data: { error: 'Missing required fields' } });
		});

		it('should reject file values before checking slug conflicts', async () => {
			const event = createActionEvent(adminUser, {
				...validProviderData,
				name: new File(['content'], 'name.txt')
			});
			const result = await actions.create(event);

			expect(result).toMatchObject({ status: 400, data: { error: 'Missing required fields' } });
			expect(mockDb.select).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should reject file URL values before URL validation', async () => {
			const event = createActionEvent(adminUser, {
				...validProviderData,
				authorizationUrl: new File(['content'], 'authorize.txt')
			});
			const result = await actions.create(event);

			expect(result).toMatchObject({ status: 400, data: { error: 'Missing required fields' } });
			expect(mockValidateOidcProviderUrls).not.toHaveBeenCalled();
			expect(mockDb.select).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 400 for invalid slug format', async () => {
			const event = createActionEvent(adminUser, {
				...validProviderData,
				slug: 'INVALID SLUG!'
			});
			const result = await actions.create(event);
			expect(result).toMatchObject({
				status: 400,
				data: { error: 'Slug must contain only lowercase letters, numbers, and hyphens' }
			});
		});

		it('should return 400 when provider URLs are unsafe', async () => {
			mockValidateOidcProviderUrls.mockResolvedValue(
				'tokenUrl: URL resolves to a private or reserved IP address'
			);

			const event = createActionEvent(adminUser, validProviderData);
			const result = await actions.create(event);
			expect(result).toMatchObject({
				status: 400,
				data: { error: 'tokenUrl: URL resolves to a private or reserved IP address' }
			});
		});

		it('should return 400 when provider field validation fails before checking slug conflicts', async () => {
			mockValidateOidcProviderFields.mockResolvedValueOnce({
				ok: false,
				error: 'providerType must be OIDC'
			});

			const event = createActionEvent(adminUser, {
				...validProviderData,
				providerType: 'SAML'
			});
			const result = await actions.create(event);

			expect(result).toMatchObject({
				status: 400,
				data: { error: 'providerType must be OIDC' }
			});
			expect(mockDb.select).not.toHaveBeenCalled();
			expect(mockDb.insert).not.toHaveBeenCalled();
		});

		it('should return 400 when slug already exists', async () => {
			mockSelectResult(mockDb, [{ id: 1 }]);

			const event = createActionEvent(adminUser, validProviderData);
			const result = await actions.create(event);
			expect(result).toMatchObject({
				status: 400,
				data: { error: 'A provider with this slug already exists' }
			});
		});

		it('should create provider and redirect on success', async () => {
			mockSelectResult(mockDb, []); // no existing slug

			const event = createActionEvent(adminUser, validProviderData);
			await expect(actions.create(event)).rejects.toMatchObject({
				status: 302,
				location: '/admin/oidc-providers'
			});
			expect(mockDb.insert).toHaveBeenCalled();
		});

		it.each(['-1', '1.5', 'Infinity', '9007199254740992'])(
			'should normalize invalid displayOrder %s to zero',
			async (displayOrder) => {
				mockSelectResult(mockDb, []); // no existing slug
				const insertChain = {
					values: vi.fn().mockResolvedValue(undefined)
				};
				mockDb.insert.mockReturnValue(insertChain as never);

				const event = createActionEvent(adminUser, {
					...validProviderData,
					displayOrder
				});

				await expect(actions.create(event)).rejects.toMatchObject({
					status: 302,
					location: '/admin/oidc-providers'
				});
				expect(insertChain.values).toHaveBeenCalledWith(
					expect.objectContaining({ displayOrder: 0 })
				);
			}
		);

		it('should return 500 when insert fails', async () => {
			mockSelectResult(mockDb, []); // no existing slug
			mockDb.insert.mockImplementationOnce(() => {
				throw new Error('DB error');
			});

			const event = createActionEvent(adminUser, validProviderData);
			const result = await actions.create(event);
			expect(result).toMatchObject({
				status: 500,
				data: { error: expect.stringContaining('Failed to create OIDC provider') }
			});
		});
	});
});
