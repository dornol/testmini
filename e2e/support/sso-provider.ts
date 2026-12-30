import { expect, type APIRequestContext } from '@playwright/test';
import type { FakeIdp } from './fake-idp';

const form = { 'x-sveltekit-action': 'true', accept: 'application/json' };

/** Registers an OpenID Connect provider that points at the fake IdP, through the admin form. */
export async function createProvider(
	request: APIRequestContext,
	idp: FakeIdp,
	options: {
		name: string;
		slug: string;
		clientId: string;
		clientSecret: string;
		autoRegister: boolean;
		trustUnverifiedEmail?: boolean;
	}
): Promise<number> {
	const created = await request.post('/admin/oidc-providers/new?/create', {
		form: {
			name: options.name,
			slug: options.slug,
			providerType: 'OIDC',
			clientId: options.clientId,
			clientSecret: options.clientSecret,
			issuerUrl: idp.issuerUrl,
			jwksUri: idp.jwksUri,
			authorizationUrl: idp.authorizationUrl,
			tokenUrl: idp.tokenUrl,
			scopes: 'openid profile email',
			...(options.autoRegister ? { autoRegister: 'on' } : {}),
			...(options.trustUnverifiedEmail ? { trustUnverifiedEmail: 'on' } : {})
		},
		headers: form
	});
	expect((await created.json()).type, 'the app accepts the provider').toBe('redirect');

	const list = await (await request.get('/admin/oidc-providers')).text();
	const id = Number(
		list
			.split(options.name)[0]
			.match(/\/admin\/oidc-providers\/(\d+)(?!.*\/admin\/oidc-providers\/\d+)/s)?.[1]
	);
	expect(id).toBeGreaterThan(0);
	return id;
}

/** A provider with accounts linked to it can only be disabled, so remove the users first. */
export async function deleteProvider(request: APIRequestContext, id: number) {
	await request.post(`/admin/oidc-providers/${id}?/deleteProvider`, { form: {}, headers: form });
}
