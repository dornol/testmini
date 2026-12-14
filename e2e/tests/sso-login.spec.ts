import { randomUUID } from 'node:crypto';
import type { APIRequestContext, PlaywrightWorkerArgs } from '@playwright/test';
import { test, expect } from '../fixtures/auth.fixture';
import { IDP_ORIGIN, startFakeIdp, type FakeIdp } from '../support/fake-idp';

/**
 * Signing in through an OpenID Connect provider, from the login page to a session.
 *
 * Nothing else runs this path, and a framework upgrade can break it without a unit test noticing: it
 * depends on the redirect to another site, on cookies surviving the round trip, and on the server
 * calling the provider's token endpoint and key set. The provider is a small local stand-in
 * (e2e/support/fake-idp.ts); it checks the PKCE challenge, the client secret and the redirect URI the
 * app sends, and signs an ID token the app has to verify. A real provider still needs a manual check.
 *
 * It needs the production server started with e2e/support/sso-preload.mjs, which the config does for
 * E2E_SERVER=build, so it is skipped against the dev server.
 */
test.describe.serial('SSO login', () => {
	test.skip(
		process.env.E2E_SERVER !== 'build',
		'needs the production server started by the e2e config (e2e/support/sso-preload.mjs)'
	);

	const key = randomUUID().slice(0, 8);
	const slug = `sso-${key}`;
	const account = {
		clientId: `client-${key}`,
		clientSecret: randomUUID(),
		sub: `sub-${key}`,
		email: `sso-${key}@example.com`,
		name: `SSO user ${key}`
	};
	let idp: FakeIdp;
	let providerId: number | undefined;
	let userId: string | undefined;
	const form = { 'x-sveltekit-action': 'true', accept: 'application/json' };

	test.beforeAll(async ({ request }) => {
		idp = await startFakeIdp(account);
		const created = await request.post('/admin/oidc-providers/new?/create', {
			form: {
				name: `SSO ${key}`,
				slug,
				providerType: 'OIDC',
				clientId: account.clientId,
				clientSecret: account.clientSecret,
				issuerUrl: idp.issuerUrl,
				jwksUri: idp.jwksUri,
				authorizationUrl: idp.authorizationUrl,
				tokenUrl: idp.tokenUrl,
				scopes: 'openid profile email',
				autoRegister: 'on'
			},
			headers: form
		});
		expect((await created.json()).type, 'the app accepts the provider').toBe('redirect');

		const list = await (await request.get('/admin/oidc-providers')).text();
		providerId = Number(
			list
				.split(`SSO ${key}`)[0]
				.match(/\/admin\/oidc-providers\/(\d+)(?!.*\/admin\/oidc-providers\/\d+)/s)?.[1]
		);
		expect(providerId).toBeGreaterThan(0);
	});

	test.afterAll(async ({ request }) => {
		// A provider with an account linked to it can only be disabled, so the user goes first.
		if (userId)
			expect(
				(await request.post('/api/auth/admin/remove-user', { data: { userId } })).ok(),
				'the SSO user is removed'
			).toBe(true);
		if (providerId)
			await request.post(`/admin/oidc-providers/${providerId}?/deleteProvider`, {
				form: {},
				headers: form
			});
		await idp?.close();
	});

	type Runner = PlaywrightWorkerArgs['playwright'];
	/**
	 * A client with its own cookies, like a browser that has not visited yet. The test runner would
	 * give it the signed-in admin's storage state, so that is cleared on purpose.
	 */
	const newBrowser = (playwright: Runner, baseURL: string) =>
		playwright.request.newContext({ baseURL, storageState: undefined });

	/** The first step the app takes, and the provider's answer to it, without a browser in between. */
	async function startFlow(playwright: Runner, baseURL: string) {
		const api = await newBrowser(playwright, baseURL);
		const start = await api.get(`/auth/oidc/${slug}`, { maxRedirects: 0 });
		const authorizeUrl = start.headers()['location'];
		return { api, start, authorizeUrl, callbackUrl: new URL(idp.authorize(authorizeUrl)) };
	}

	const callback = (api: APIRequestContext, url: URL) =>
		api.get(url.pathname + url.search, { maxRedirects: 0 });
	const hasSession = async (api: APIRequestContext) => {
		const body = await (await api.get('/api/auth/get-session')).text();
		return body !== 'null' && !!JSON.parse(body)?.user;
	};
	const refused = /error=oidc_callback_error/;

	test('the login page offers the provider', async ({ browser, baseURL }) => {
		const context = await browser.newContext({ baseURL, storageState: undefined });
		const page = await context.newPage();
		await page.goto('/auth/login');
		await expect(page.locator(`a[href="/auth/oidc/${slug}"]`)).toHaveCount(1);
		await context.close();
	});

	test('the app sends the browser to the provider with a PKCE challenge, and keeps its state in a cookie', async ({
		playwright,
		baseURL
	}) => {
		const { start, authorizeUrl } = await startFlow(playwright, baseURL!);
		expect(start.status()).toBe(302);
		// Only the provider's own origin is allowed as an external redirect target.
		expect(authorizeUrl.startsWith(`${IDP_ORIGIN}/authorize?`)).toBe(true);
		const query = new URL(authorizeUrl).searchParams;
		expect(query.get('client_id')).toBe(account.clientId);
		expect(query.get('code_challenge_method')).toBe('S256');
		expect(query.get('redirect_uri')).toBe(
			`${new URL(baseURL!).origin}/auth/oidc/${slug}/callback`
		);
		const cookie =
			start.headersArray().find((h) => h.name.toLowerCase() === 'set-cookie')?.value ?? '';
		expect(cookie).toContain(`oidc_${slug}=`);
		expect(cookie).toMatch(/HttpOnly/i);
		expect(cookie).toMatch(/SameSite=Lax/i);
	});

	test('a visitor signs in with it in a browser and lands signed in', async ({
		browser,
		baseURL
	}) => {
		const context = await browser.newContext({ baseURL, storageState: undefined });
		// The browser never reaches the provider, and a request that follows a redirect cannot be
		// intercepted. So take the app's redirect to the provider, answer it as the provider would
		// (the user is signed in there and agrees) and hand the browser the way back, keeping the
		// app's own response, state cookie included.
		await context.route(`**/auth/oidc/${slug}`, async (route) => {
			const response = await route.fetch({ maxRedirects: 0 });
			const toProvider = response.headers()['location'];
			expect(toProvider.startsWith(`${IDP_ORIGIN}/authorize?`)).toBe(true);
			await route.fulfill({
				response,
				headers: { ...response.headers(), location: idp.authorize(toProvider) }
			});
		});
		const page = await context.newPage();
		await page.goto('/auth/login');
		await page.locator(`a[href="/auth/oidc/${slug}"]`).click();
		await page.waitForURL(/\/projects$/, { timeout: 20_000 });

		const session = await (await context.request.get('/api/auth/get-session')).json();
		expect(session.user.email).toBe(account.email);
		expect(session.user.name).toBe(account.name);
		userId = session.user.id;
		// The state cookie has done its job and is gone; the session cookie took its place.
		const names = (await context.cookies()).map((c) => c.name);
		expect(names).not.toContain(`oidc_${slug}`);
		expect(names).toContain('better-auth.session_token');
		// What the provider saw of the app's token request.
		expect(idp.tokenRequests.at(-1)).toEqual({
			codeKnown: true,
			notReused: true,
			client: true,
			redirectUri: true,
			pkce: true
		});
		await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
		await context.close();
	});

	test('a callback is accepted once, from the browser that started it, with the state it was given', async ({
		playwright,
		baseURL
	}) => {
		const ok = await startFlow(playwright, baseURL!);
		const accepted = await callback(ok.api, ok.callbackUrl);
		expect(accepted.status()).toBe(302);
		expect(accepted.headers()['location']).toBe('/projects');
		expect(await hasSession(ok.api)).toBe(true);

		// The same callback again: the state cookie was spent.
		const again = await callback(ok.api, ok.callbackUrl);
		expect(again.headers()['location']).toMatch(refused);

		const changed = await startFlow(playwright, baseURL!);
		const tampered = new URL(changed.callbackUrl);
		tampered.searchParams.set('state', 'tampered');
		const tamperedRes = await callback(changed.api, tampered);
		expect(tamperedRes.headers()['location']).toMatch(refused);
		expect(await hasSession(changed.api)).toBe(false);

		// Another browser has no state cookie to go with the callback.
		const elsewhere = await startFlow(playwright, baseURL!);
		const stranger = await newBrowser(playwright, baseURL!);
		expect((await callback(stranger, elsewhere.callbackUrl)).headers()['location']).toMatch(
			refused
		);
		expect(await hasSession(stranger)).toBe(false);
	});

	test('a made-up authorization code is refused by the provider and by the app', async ({
		playwright,
		baseURL
	}) => {
		const before = idp.tokenRequests.length;
		const flow = await startFlow(playwright, baseURL!);
		const forged = new URL(flow.callbackUrl);
		forged.searchParams.set('code', 'not-a-code');
		const res = await callback(flow.api, forged);
		expect(res.headers()['location']).toMatch(refused);
		expect(await hasSession(flow.api)).toBe(false);
		expect(idp.tokenRequests.slice(before)).toEqual([
			{ codeKnown: false, notReused: false, client: true, redirectUri: false, pkce: false }
		]);
	});
});
