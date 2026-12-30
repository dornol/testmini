import { randomUUID } from 'node:crypto';
import type { APIRequestContext, PlaywrightWorkerArgs } from '@playwright/test';
import { test, expect } from '../fixtures/auth.fixture';
import { startFakeIdp, type FakeIdp } from '../support/fake-idp';
import { createProvider, deleteProvider } from '../support/sso-provider';

/**
 * What happens to the account around an SSO sign-in, beyond the sign-in itself (sso-login.spec.ts):
 * a provider that does not register people by itself leaves a new user waiting for an admin, and a
 * signed-in user can attach another provider to the account.
 *
 * Like sso-login it needs the production server started with e2e/support/sso-preload.mjs.
 */
type Runner = PlaywrightWorkerArgs['playwright'];
const newBrowser = (playwright: Runner, baseURL: string) =>
	playwright.request.newContext({ baseURL, storageState: undefined });
const form = { 'x-sveltekit-action': 'true', accept: 'application/json' };

/** Takes the app's redirect to the provider and answers as the provider, up to the callback. */
async function signIn(api: APIRequestContext, idp: FakeIdp, slug: string, query = '') {
	const start = await api.get(`/auth/oidc/${slug}${query}`, { maxRedirects: 0 });
	expect(start.status()).toBe(302);
	const callback = new URL(idp.authorize(start.headers()['location']));
	return api.get(callback.pathname + callback.search, { maxRedirects: 0 });
}
const sessionUser = async (api: APIRequestContext) => {
	const body = await (await api.get('/api/auth/get-session')).text();
	return body === 'null' ? null : (JSON.parse(body)?.user ?? null);
};

test.describe('SSO accounts', () => {
	test.skip(
		process.env.E2E_SERVER !== 'build',
		'needs the production server started by the e2e config (e2e/support/sso-preload.mjs)'
	);

	test.describe.serial('a provider that does not register people by itself', () => {
		const key = randomUUID().slice(0, 8);
		const slug = `sso-wait-${key}`;
		const account = {
			clientId: `client-${key}`,
			clientSecret: randomUUID(),
			sub: `sub-${key}`,
			email: `wait-${key}@example.com`,
			name: `Waiting ${key}`
		};
		let idp: FakeIdp;
		let providerId: number | undefined;
		let userId: string | undefined;

		test.beforeAll(async ({ request }) => {
			idp = await startFakeIdp(account);
			providerId = await createProvider(request, idp, {
				name: `SSO wait ${key}`,
				slug,
				...account,
				autoRegister: false
			});
		});

		test.afterAll(async ({ request }) => {
			if (userId) await request.post('/api/auth/admin/remove-user', { data: { userId } });
			if (providerId) await deleteProvider(request, providerId);
			await idp?.close();
		});

		test('a new user lands on the waiting page, is listed for the admin and cannot use the app', async ({
			playwright,
			baseURL,
			request
		}) => {
			const api = await newBrowser(playwright, baseURL!);
			const done = await signIn(api, idp, slug);
			expect(done.headers()['location']).toBe('/auth/pending');

			const user = await sessionUser(api);
			expect(user.email).toBe(account.email);
			userId = user.id;

			// The app itself is closed to them.
			const app = await api.get('/projects', { maxRedirects: 0 });
			expect(app.headers()['location']).toBe('/auth/pending');

			// And the admin sees them in the list of people waiting.
			const waiting = await (await request.get('/admin/users?pending=true')).text();
			expect(waiting).toContain(account.email);
			await api.dispose();
		});

		test('after the admin approves, the next sign-in goes to the app with the same account', async ({
			playwright,
			baseURL,
			request
		}) => {
			const approved = await request.post('/admin/users?/approve', {
				form: { userId: userId! },
				headers: form
			});
			expect((await approved.json()).type).toBe('success');

			const api = await newBrowser(playwright, baseURL!);
			const done = await signIn(api, idp, slug);
			expect(done.headers()['location']).toBe('/projects');
			expect((await sessionUser(api)).id).toBe(userId);
			await api.dispose();
		});
	});

	test.describe.serial('linking a provider to the signed-in account', () => {
		const key = randomUUID().slice(0, 8);
		const first = `sso-first-${key}`;
		const second = `sso-second-${key}`;
		const account = {
			clientId: `client-${key}`,
			clientSecret: randomUUID(),
			sub: `sub-${key}`,
			email: `link-${key}@example.com`,
			name: `Linker ${key}`
		};
		let idp: FakeIdp;
		const providerIds: number[] = [];
		let userId: string | undefined;

		test.beforeAll(async ({ request }) => {
			idp = await startFakeIdp(account);
			for (const [name, slug] of [
				[`SSO first ${key}`, first],
				[`SSO second ${key}`, second]
			])
				providerIds.push(
					await createProvider(request, idp, { name, slug, ...account, autoRegister: true })
				);
		});

		test.afterAll(async ({ request }) => {
			if (userId) await request.post('/api/auth/admin/remove-user', { data: { userId } });
			for (const id of providerIds) await deleteProvider(request, id);
			await idp?.close();
		});

		test('a signed-in user attaches a second provider and the account page lists it', async ({
			playwright,
			baseURL
		}) => {
			const api = await newBrowser(playwright, baseURL!);
			expect((await signIn(api, idp, first)).headers()['location']).toBe('/projects');
			const user = await sessionUser(api);
			userId = user.id;

			// Before: the first provider is linked and the second is offered.
			const before = await (await api.get('/auth/account')).text();
			expect(before).toContain(`/auth/oidc/${second}?link=true`);
			expect(before).not.toContain(`/auth/oidc/${first}?link=true`);
			// A linked account is a row with its own unlink button.
			const unlink = (html: string) => html.split('연동 해제').length - 1;
			const linkedBefore = unlink(before);
			expect(linkedBefore).toBeGreaterThan(0);

			const linked = await signIn(api, idp, second, '?link=true');
			expect(linked.headers()['location']).toBe('/auth/account');
			// Still the same person: linking does not start a new user.
			expect((await sessionUser(api)).id).toBe(userId);

			// After: both are listed as linked and nothing is left to offer.
			const afterRes = await api.get('/auth/account');
			const after = await afterRes.text();
			expect(unlink(after)).toBe(linkedBefore * 2);
			expect(after).not.toContain(`?link=true`);
			await api.dispose();
		});
	});
	test.describe.serial('signing in with an email an existing account already has', () => {
		const key = randomUUID().slice(0, 8);
		const email = `shared-${key}@example.com`;
		const slugs = { owner: `sso-own-${key}`, other: `sso-oth-${key}` };
		const clientId = `client-${key}`;
		const clientSecret = randomUUID();
		// One provider says who the person is, a second one sends the same email with another subject.
		const owner = { clientId, clientSecret, sub: `owner-${key}`, email, name: `Owner ${key}` };
		const other = { ...owner, sub: `other-${key}`, name: `Other ${key}`, emailVerified: false };
		let ownerIdp: FakeIdp;
		let otherIdp: FakeIdp;
		const providerIds: number[] = [];
		let userId: string | undefined;

		test.beforeAll(async ({ request }) => {
			ownerIdp = await startFakeIdp(owner);
			providerIds.push(
				await createProvider(request, ownerIdp, {
					name: `SSO own ${key}`,
					slug: slugs.owner,
					...owner,
					autoRegister: true
				})
			);
		});

		test.afterAll(async ({ request }) => {
			if (userId) await request.post('/api/auth/admin/remove-user', { data: { userId } });
			for (const id of providerIds) await deleteProvider(request, id);
			await ownerIdp?.close();
			await otherIdp?.close();
		});

		test('an email the provider did not verify does not open the account; a verified one does', async ({
			request,
			playwright,
			baseURL
		}) => {
			// The account exists because its owner signed in once.
			const first = await newBrowser(playwright, baseURL!);
			expect((await signIn(first, ownerIdp, slugs.owner)).headers()['location']).toBe('/projects');
			userId = (await sessionUser(first)).id;
			await first.dispose();

			// A second provider (same email, other subject) is told apart only by what it vouches for.
			// It needs its own port, so the first provider has to step aside while it runs.
			await ownerIdp.close();
			otherIdp = await startFakeIdp(other);
			providerIds.push(
				await createProvider(request, otherIdp, {
					name: `SSO oth ${key}`,
					slug: slugs.other,
					...other,
					autoRegister: true
				})
			);

			const stranger = await newBrowser(playwright, baseURL!);
			const refused = await signIn(stranger, otherIdp, slugs.other);
			expect(refused.headers()['location']).toBe('/auth/login?error=oidc_email_unverified');
			expect(await sessionUser(stranger), 'no session was started').toBeNull();
			await stranger.dispose();

			// The provider now vouches for the email: the same sign-in reaches the same account.
			other.emailVerified = true;
			const verified = await newBrowser(playwright, baseURL!);
			expect((await signIn(verified, otherIdp, slugs.other)).headers()['location']).toBe(
				'/projects'
			);
			expect((await sessionUser(verified)).id).toBe(userId);
			await verified.dispose();
		});

		test('a provider the admin chose to trust opens the account without the verified claim', async ({
			request,
			playwright,
			baseURL
		}) => {
			// A new provider entry (so no link to this account exists yet) with the trust setting on.
			const trusting = `sso-trust-${key}`;
			providerIds.push(
				await createProvider(request, otherIdp, {
					name: `SSO trust ${key}`,
					slug: trusting,
					...other,
					autoRegister: true,
					trustUnverifiedEmail: true
				})
			);
			other.emailVerified = false;
			const api = await newBrowser(playwright, baseURL!);
			expect((await signIn(api, otherIdp, trusting)).headers()['location']).toBe('/projects');
			expect((await sessionUser(api)).id, 'the same account').toBe(userId);
			await api.dispose();
		});
	});
});
