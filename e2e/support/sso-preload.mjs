// Loaded into the app server when e2e starts the production build (`node --import`), for
// e2e/tests/sso-login.spec.ts. The app only calls an identity provider whose host resolves to a
// public address over https, so a test provider on this machine would be refused. This makes the
// made-up host idp.test look public to that check and sends the app's own requests for it to the
// provider the spec runs. Nothing else is touched: every other host goes to the real thing.
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';

// Keep in step with IDP_HOST, IDP_PORT and IDP_LOCAL_PORT in fake-idp.ts.
const HOST = 'idp.test';
const LOCAL_PORT = '9444';

const realLookup = dns.promises.lookup.bind(dns.promises);
dns.promises.lookup = async (host, options) =>
	host === HOST
		? options?.all
			? [{ address: '93.184.216.34', family: 4 }]
			: { address: '93.184.216.34', family: 4 }
		: realLookup(host, options);
syncBuiltinESMExports();

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
	const url = new URL(
		typeof input === 'string' || input instanceof URL ? String(input) : input.url
	);
	if (url.hostname !== HOST) return realFetch(input, init);
	url.protocol = 'http:';
	url.hostname = '127.0.0.1';
	url.port = LOCAL_PORT;
	return realFetch(url, init);
};
