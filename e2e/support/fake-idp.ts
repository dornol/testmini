import crypto from 'node:crypto';
import http from 'node:http';

/**
 * A small OpenID Connect provider for e2e/tests/sso-login.spec.ts.
 *
 * The app is told the provider lives at IDP_ORIGIN, a made-up public https address. The browser never
 * reaches it: the spec answers the authorization request itself (`authorize`). The two server-side
 * calls, the token endpoint and the key set, arrive on a local port through sso-preload.mjs.
 */
export const IDP_HOST = 'idp.test';
export const IDP_PORT = 9443;
export const IDP_LOCAL_PORT = 9444;
export const IDP_ORIGIN = `https://${IDP_HOST}:${IDP_PORT}`;

export type TokenRequest = {
	/** Every check the provider made on the app's request to the token endpoint. */
	codeKnown: boolean;
	notReused: boolean;
	client: boolean;
	redirectUri: boolean;
	pkce: boolean;
};

export type FakeIdp = Awaited<ReturnType<typeof startFakeIdp>>;

export async function startFakeIdp(account: {
	clientId: string;
	clientSecret: string;
	sub: string;
	email: string;
	/** What the provider says about the email; read at every sign-in, so a spec may change it. Default true. */
	emailVerified?: boolean;
	name: string;
}) {
	const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
	const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' };
	const codes = new Map<
		string,
		{ challenge: string | null; method: string | null; redirectUri: string; used: boolean }
	>();
	// The app caches a key set by its address. Every instance has keys of its own, so each also gets
	// an address of its own, or a later instance would be checked against an earlier one's keys.
	const jwksPath = `/jwks-${crypto.randomBytes(6).toString('hex')}`;
	const tokenRequests: TokenRequest[] = [];
	const b64 = (data: string | Buffer) => Buffer.from(data).toString('base64url');

	function idToken() {
		const now = Math.floor(Date.now() / 1000);
		const header = b64(JSON.stringify({ alg: 'RS256', kid: 'e2e', typ: 'JWT' }));
		const payload = b64(
			JSON.stringify({
				iss: IDP_ORIGIN,
				aud: account.clientId,
				sub: account.sub,
				iat: now,
				exp: now + 300,
				email: account.email,
				email_verified: account.emailVerified ?? true,
				name: account.name
			})
		);
		const signature = crypto
			.createSign('RSA-SHA256')
			.update(`${header}.${payload}`)
			.sign(privateKey);
		return `${header}.${payload}.${b64(signature)}`;
	}

	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url ?? '/', IDP_ORIGIN);
		res.setHeader('content-type', 'application/json');

		if (url.pathname === jwksPath) return res.end(JSON.stringify({ keys: [jwk] }));

		if (url.pathname === '/token' && req.method === 'POST') {
			let body = '';
			for await (const chunk of req) body += chunk;
			const form = new URLSearchParams(body);
			const entry = codes.get(form.get('code') ?? '');
			const request: TokenRequest = {
				codeKnown: !!entry,
				notReused: !!entry && !entry.used,
				client:
					form.get('client_id') === account.clientId &&
					form.get('client_secret') === account.clientSecret,
				redirectUri: !!entry && form.get('redirect_uri') === entry.redirectUri,
				pkce:
					!!entry &&
					entry.method === 'S256' &&
					crypto
						.createHash('sha256')
						.update(form.get('code_verifier') ?? '')
						.digest('base64url') === entry.challenge
			};
			tokenRequests.push(request);
			if (!Object.values(request).every(Boolean)) {
				res.statusCode = 400;
				return res.end(JSON.stringify({ error: 'invalid_grant' }));
			}
			entry!.used = true;
			return res.end(
				JSON.stringify({
					access_token: crypto.randomBytes(8).toString('hex'),
					token_type: 'Bearer',
					expires_in: 300,
					id_token: idToken()
				})
			);
		}

		res.statusCode = 404;
		res.end('{}');
	});
	await new Promise<void>((resolve) => server.listen(IDP_LOCAL_PORT, '127.0.0.1', resolve));

	return {
		jwksUri: `${IDP_ORIGIN}${jwksPath}`,
		tokenUrl: `${IDP_ORIGIN}/token`,
		authorizationUrl: `${IDP_ORIGIN}/authorize`,
		issuerUrl: IDP_ORIGIN,
		tokenRequests,
		/**
		 * What a provider does with the authorization request the app redirected the browser to: the
		 * user is already signed in and agrees, so it sends the browser back with a one-time code.
		 */
		authorize(authorizationRequestUrl: string): string {
			const query = new URL(authorizationRequestUrl).searchParams;
			const redirectUri = query.get('redirect_uri')!;
			const code = crypto.randomBytes(16).toString('hex');
			codes.set(code, {
				challenge: query.get('code_challenge'),
				method: query.get('code_challenge_method'),
				redirectUri,
				used: false
			});
			const back = new URL(redirectUri);
			back.searchParams.set('code', code);
			back.searchParams.set('state', query.get('state')!);
			return back.toString();
		},
		close: () => new Promise<void>((resolve) => server.close(() => resolve()))
	};
}
