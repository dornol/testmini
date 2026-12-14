import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockDb, mockSelectResult } from '#lib/server/test-helpers/mock-db.ts';

const mockDb = createMockDb();
const mockEnv = vi.hoisted(() => ({ ORIGIN: 'http://localhost:5173' as string | undefined }));

vi.mock('#lib/server/db/index.ts', () => ({ db: mockDb, col: mockDb.col, sql: mockDb.sql }));
vi.mock('#lib/server/db/schema.ts', () => ({
	oidcProvider: {
		slug: 'slug',
		enabled: 'enabled'
	}
}));
vi.mock('drizzle-orm', () => ({
	and: vi.fn((...args: unknown[]) => args),
	eq: vi.fn((a: unknown, b: unknown) => [a, b])
}));
vi.mock('#lib/server/crypto.ts', () => ({
	encrypt: vi.fn((value: string) => `encrypted:${value}`)
}));
vi.mock('$app/env/private', async () =>
	(await import('#lib/server/test-helpers/env-mock.ts')).envModule(() => mockEnv)
);
vi.mock('#lib/server/logger.ts', () => ({
	childLogger: () => ({
		info: vi.fn(),
		warn: vi.fn()
	})
}));

const { GET } = await import('./+server');

describe('OIDC authorization start', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockEnv.ORIGIN = 'http://localhost:5173';
	});

	it('rejects malformed provider slugs before database or cookie access', async () => {
		const cookies = {
			set: vi.fn(),
			get: vi.fn(),
			delete: vi.fn()
		};

		await expect(
			GET({
				params: { slug: 'bad\nslug' },
				cookies,
				url: new URL('http://localhost:5173/auth/oidc/bad%0Aslug')
			} as never)
		).rejects.toMatchObject({ status: 404 });

		expect(mockDb.select).not.toHaveBeenCalled();
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it('sends the browser to the identity provider, and only to that provider origin', async () => {
		mockSelectResult(mockDb, [
			{
				slug: 'okta',
				enabled: true,
				clientId: 'client-1',
				scopes: 'openid profile email',
				authorizationUrl: 'https://login.example.com/oauth2/authorize'
			}
		]);
		const cookies = { set: vi.fn(), get: vi.fn(), delete: vi.fn() };

		const thrown = await Promise.resolve(
			GET({
				params: { slug: 'okta' },
				cookies,
				url: new URL('http://localhost:5173/auth/oidc/okta')
			} as never)
		).then(
			() => null,
			(error: { status: number; location: string } | null) => error
		);

		// A redirect is thrown. SvelteKit 3 refuses an external one unless it is allowed here.
		expect(thrown).toMatchObject({ status: 302 });
		const target = new URL(thrown!.location);
		expect(target.origin).toBe('https://login.example.com');
		expect(target.searchParams.get('client_id')).toBe('client-1');
		expect(target.searchParams.get('redirect_uri')).toBe(
			'http://localhost:5173/auth/oidc/okta/callback'
		);
		expect(target.searchParams.get('code_challenge_method')).toBe('S256');
		expect(cookies.set).toHaveBeenCalledTimes(1);
	});

	it('rejects missing ORIGIN before provider lookup or cookie write', async () => {
		mockEnv.ORIGIN = undefined;
		const cookies = {
			set: vi.fn(),
			get: vi.fn(),
			delete: vi.fn()
		};

		await expect(
			GET({
				params: { slug: 'okta' },
				cookies,
				url: new URL('http://localhost:5173/auth/oidc/okta')
			} as never)
		).rejects.toMatchObject({ status: 500 });

		expect(mockDb.select).not.toHaveBeenCalled();
		expect(cookies.set).not.toHaveBeenCalled();
	});
});
