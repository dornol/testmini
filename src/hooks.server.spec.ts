import { describe, it, expect, vi, beforeEach } from 'vitest';

// --- Mock all dependencies before importing hooks ---

const mockLogger = {
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
	debug: vi.fn(),
	fatal: vi.fn(),
	child: vi.fn(() => mockLogger)
};

vi.mock('#lib/server/logger.ts', () => ({
	logger: mockLogger,
	childLogger: vi.fn(() => mockLogger)
}));

vi.mock('$app/environment', () => ({
	building: true // prevent startup migrations/seed from running
}));

vi.mock('@sveltejs/kit/hooks', () => ({
	sequence: (...handlers: unknown[]) => {
		// Return a handle function that chains all handlers in sequence
		return async ({ event, resolve }: { event: unknown; resolve: unknown }) => {
			let currentResolve = resolve;
			// Chain handlers in reverse order so the first handler is outermost
			for (let i = handlers.length - 1; i >= 0; i--) {
				const handler = handlers[i] as (opts: {
					event: unknown;
					resolve: unknown;
				}) => Promise<Response>;
				const nextResolve = currentResolve;
				currentResolve = (evt: unknown) => handler({ event: evt, resolve: nextResolve as never });
			}
			return (currentResolve as (evt: unknown) => Promise<Response>)(event);
		};
	}
}));

vi.mock('@sveltejs/kit', () => ({
	redirect: (status: number, location: string) => {
		throw { status, location };
	},
	error: (status: number, message: string) => {
		throw { status, body: { message } };
	}
}));

vi.mock('#lib/server/auth.ts', () => ({
	auth: {
		api: {
			getSession: vi.fn().mockResolvedValue(null)
		}
	}
}));

vi.mock('better-auth/svelte-kit', () => ({
	svelteKitHandler: vi.fn().mockResolvedValue(new Response('ok'))
}));

vi.mock('#lib/paraglide/runtime.js', () => ({
	getTextDirection: vi.fn().mockReturnValue('ltr')
}));

vi.mock('#lib/paraglide/server.js', () => ({
	paraglideMiddleware: vi.fn(
		(_req: unknown, cb: (opts: { request: Request; locale: string }) => Response) => {
			// Just pass through to the callback with the original request
			return cb({ request: _req as Request, locale: 'en' });
		}
	)
}));

vi.mock('#lib/server/rate-limit.ts', () => ({
	checkRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 99 }),
	rateLimitMultiplier: () => 1
}));

vi.mock('#lib/server/db/migrate.ts', () => ({
	runMigrations: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('#lib/server/db/seed.ts', () => ({
	seedAdminUser: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('#lib/server/report-scheduler.ts', () => ({
	initReportScheduler: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('#lib/server/db/index.ts', () => ({
	db: {
		select: vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockResolvedValue([{ approved: true }])
			})
		})
	}
}));

vi.mock('#lib/server/db/auth.schema.ts', () => ({
	user: { id: 'id', approved: 'approved' }
}));

vi.mock('drizzle-orm', () => ({
	eq: vi.fn()
}));

// --- Import the handle function after mocks are set up ---

const { handle, handleError } = await import('./hooks.server');

// --- Helpers ---

function createMockEvent(overrides: {
	url?: string;
	method?: string;
	pathname?: string;
	headers?: HeadersInit;
}) {
	const url = overrides.url ?? `http://localhost:5173${overrides.pathname ?? '/dashboard'}`;
	const method = overrides.method ?? 'GET';

	return {
		request: new Request(url, { method, headers: overrides.headers }),
		url: new URL(url),
		locals: {} as Record<string, unknown>,
		getClientAddress: () => '127.0.0.1',
		cookies: {
			get: () => undefined,
			set: () => {},
			delete: () => {},
			getAll: () => [],
			serialize: () => ''
		},
		params: {},
		route: { id: '' },
		isDataRequest: false,
		isSubRequest: false,
		platform: undefined,
		fetch: globalThis.fetch
	};
}

function createMockResolve(status = 200, delayMs = 0) {
	return async () => {
		if (delayMs > 0) {
			await new Promise((r) => setTimeout(r, delayMs));
		}
		return new Response('ok', { status, headers: new Headers() });
	};
}

describe('hooks.server.ts — request logging', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should log info for normal successful request', async () => {
		const event = createMockEvent({ pathname: '/dashboard' });
		const resolve = createMockResolve(200);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.info).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'GET',
				path: '/dashboard',
				status: 200,
				durationMs: expect.any(Number)
			}),
			'Request completed'
		);
	});

	it('should log warn for 4xx response', async () => {
		const event = createMockEvent({ pathname: '/not-found' });
		const resolve = createMockResolve(404);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.warn).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'GET',
				path: '/not-found',
				status: 404,
				durationMs: expect.any(Number)
			}),
			'Request completed'
		);
	});

	it('should log error for 5xx response', async () => {
		const event = createMockEvent({ pathname: '/api/broken' });
		const resolve = createMockResolve(500);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.error).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'GET',
				path: '/api/broken',
				status: 500,
				durationMs: expect.any(Number)
			}),
			'Request completed'
		);
	});

	it('should log warn with "slow request" when duration exceeds 1000ms', async () => {
		const event = createMockEvent({ pathname: '/api/slow' });

		// Simulate a slow resolve by manipulating Date.now
		const originalNow = Date.now;
		let callCount = 0;
		vi.spyOn(Date, 'now').mockImplementation(() => {
			callCount++;
			// First call is start, subsequent calls return start + 1500ms
			if (callCount <= 1) return 1000000;
			return 1001500;
		});

		const resolve = createMockResolve(200);
		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.warn).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'GET',
				path: '/api/slow',
				durationMs: 1500
			}),
			'slow request'
		);

		Date.now = originalNow;
		vi.restoreAllMocks();
	});

	it('should skip logging for /_app/ static asset paths', async () => {
		const event = createMockEvent({ pathname: '/_app/immutable/chunk-abc.js' });
		const resolve = createMockResolve(200);

		await handle({ event: event as never, resolve: resolve as never });

		// Logger should NOT be called with the static asset path
		expect(mockLogger.info).not.toHaveBeenCalledWith(
			expect.objectContaining({ path: '/_app/immutable/chunk-abc.js' }),
			expect.any(String)
		);
	});

	it('should skip logging for /favicon paths', async () => {
		const event = createMockEvent({ pathname: '/favicon.ico' });
		const resolve = createMockResolve(200);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.info).not.toHaveBeenCalledWith(
			expect.objectContaining({ path: '/favicon.ico' }),
			expect.any(String)
		);
	});

	it('should skip logging for /robots.txt', async () => {
		const event = createMockEvent({ pathname: '/robots.txt' });
		const resolve = createMockResolve(200);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.info).not.toHaveBeenCalledWith(
			expect.objectContaining({ path: '/robots.txt' }),
			expect.any(String)
		);
	});

	it('should skip logging for /health endpoint', async () => {
		const event = createMockEvent({ pathname: '/health' });
		const resolve = createMockResolve(200);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.info).not.toHaveBeenCalledWith(
			expect.objectContaining({ path: '/health' }),
			expect.any(String)
		);
	});

	it('should assign a requestId to event.locals', async () => {
		const event = createMockEvent({ pathname: '/dashboard' });
		const resolve = createMockResolve(200);

		await handle({ event: event as never, resolve: resolve as never });

		expect(event.locals.requestId).toBeDefined();
		expect(typeof event.locals.requestId).toBe('string');
		// UUID format check
		expect(event.locals.requestId).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
		);
	});

	it('should include requestId in log metadata', async () => {
		const event = createMockEvent({ pathname: '/api/test' });
		const resolve = createMockResolve(200);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.info).toHaveBeenCalledWith(
			expect.objectContaining({
				requestId: expect.stringMatching(
					/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
				)
			}),
			'Request completed'
		);
	});

	it('should log POST method correctly', async () => {
		const event = createMockEvent({ pathname: '/api/data', method: 'POST' });
		const resolve = createMockResolve(201);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.info).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'POST',
				path: '/api/data',
				status: 201
			}),
			'Request completed'
		);
	});

	it('should log error for 503 (5xx boundary)', async () => {
		const event = createMockEvent({ pathname: '/api/unavailable' });
		const resolve = createMockResolve(503);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.error).toHaveBeenCalledWith(
			expect.objectContaining({ status: 503 }),
			'Request completed'
		);
	});

	it('should log warn for 400 (4xx boundary)', async () => {
		const event = createMockEvent({ pathname: '/api/bad' });
		const resolve = createMockResolve(400);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.warn).toHaveBeenCalledWith(
			expect.objectContaining({ status: 400 }),
			'Request completed'
		);
	});

	it('should log info for 301 redirect', async () => {
		const event = createMockEvent({ pathname: '/old-page' });
		const resolve = createMockResolve(301);

		await handle({ event: event as never, resolve: resolve as never });

		expect(mockLogger.info).toHaveBeenCalledWith(
			expect.objectContaining({ status: 301 }),
			'Request completed'
		);
	});
});

describe('hooks.server.ts — error logging', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('redacts common secret patterns from Error logs', () => {
		const event = createMockEvent({ pathname: '/api/failure', method: 'POST' });
		event.locals.requestId = 'request-1';
		const err = new Error('upstream failed Authorization: Bearer ghp_secret123456');
		err.stack = 'Error: upstream failed Authorization: Bearer ghp_secret123456';
		err.cause = new Error('retry failed apiToken=ghp_secret123456');

		const result = handleError({ kind: 'unknown', error: err, event: event as never } as never);

		expect(result).toEqual({ message: 'An unexpected error occurred.' });
		const [meta] = mockLogger.error.mock.calls[0];
		const serialized = JSON.stringify(meta);
		expect(serialized).not.toContain('ghp_secret123456');
		expect(serialized).toContain('[redacted]');
		expect(meta).toMatchObject({
			requestId: 'request-1',
			method: 'POST',
			path: '/api/failure',
			status: 500
		});
	});

	it('passes an error raised with error(...) through unchanged and does not log it', () => {
		const event = createMockEvent({ pathname: '/projects/1/releases/9' });
		const body = { status: 404, message: 'Release not found' };

		expect(handleError({ kind: 'app', error: body, event: event as never } as never)).toBe(body);
		expect(mockLogger.error).not.toHaveBeenCalled();
	});

	it('passes a framework error such as a 404 through unchanged and does not log it', () => {
		const event = createMockEvent({ pathname: '/nowhere' });
		const body = { status: 404, message: 'Not Found' };

		expect(handleError({ kind: 'framework', error: body, event: event as never } as never)).toBe(
			body
		);
		expect(mockLogger.error).not.toHaveBeenCalled();
	});

	it('hides an unexpected error behind a generic message and logs it as a 500', () => {
		const event = createMockEvent({ pathname: '/api/boom', method: 'PUT' });

		const result = handleError({
			kind: 'unknown',
			error: new Error('connection refused to 10.0.0.5'),
			event: event as never
		} as never);

		expect(result).toEqual({ message: 'An unexpected error occurred.' });
		expect(JSON.stringify(result)).not.toContain('10.0.0.5');
		expect(mockLogger.error).toHaveBeenCalledWith(
			expect.objectContaining({ method: 'PUT', path: '/api/boom', status: 500 }),
			'Unexpected server error'
		);
	});

	it('redacts common secret patterns from non-Error thrown values', () => {
		const event = createMockEvent({ pathname: '/api/object-error' });
		const thrown = {
			message: 'private_token=glpat-secret123',
			nested: { header: 'Authorization: Basic dXNlcjpzZWNyZXQ=' }
		};

		handleError({ kind: 'unknown', error: thrown, event: event as never } as never);

		const [meta] = mockLogger.error.mock.calls[0];
		const serialized = JSON.stringify(meta);
		expect(serialized).not.toContain('glpat-secret123');
		expect(serialized).not.toContain('dXNlcjpzZWNyZXQ=');
		expect(serialized).toContain('[redacted]');
	});
});

describe('hooks.server.ts — same-origin guard', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should reject cross-origin unsafe requests before route handling', async () => {
		const event = createMockEvent({
			method: 'POST',
			pathname: '/api/projects/1/tags',
			headers: { origin: 'https://evil.example' }
		});
		const resolve = vi.fn(async () => new Response('ok'));

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.status).toBe(403);
		expect(await response.text()).toBe('Forbidden');
		expect(resolve).not.toHaveBeenCalled();
		expect(mockLogger.warn).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'POST',
				path: '/api/projects/1/tags',
				origin: 'https://evil.example'
			}),
			'Rejected cross-origin unsafe request'
		);
	});

	it('should allow same-origin unsafe requests', async () => {
		const event = createMockEvent({
			method: 'POST',
			pathname: '/api/projects/1/tags',
			headers: { origin: 'http://localhost:5173' }
		});
		const resolve = vi.fn(async () => new Response('ok'));

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.status).toBe(200);
		expect(resolve).toHaveBeenCalledTimes(1);
	});

	it('should reject cross-site unsafe requests identified by Fetch Metadata before route handling', async () => {
		const event = createMockEvent({
			method: 'POST',
			pathname: '/api/projects/1/tags',
			headers: { 'sec-fetch-site': 'cross-site' }
		});
		const resolve = vi.fn(async () => new Response('ok'));

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.status).toBe(403);
		expect(await response.text()).toBe('Forbidden');
		expect(resolve).not.toHaveBeenCalled();
		expect(mockLogger.warn).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'POST',
				path: '/api/projects/1/tags'
			}),
			'Rejected cross-site unsafe request'
		);
	});

	it('should allow API key unsafe requests without same-origin origin', async () => {
		const event = createMockEvent({
			method: 'POST',
			pathname: '/api/mcp',
			headers: {
				origin: 'https://automation.example',
				'sec-fetch-site': 'cross-site',
				authorization: 'Bearer tmk_test'
			}
		});
		const resolve = vi.fn(async () => new Response('ok'));

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.status).toBe(200);
		expect(resolve).toHaveBeenCalledTimes(1);
	});

	// SvelteKit's own origin check runs first and turns away a change request with no Origin and no
	// Content-Type. The app's guard is a second layer: it also refuses the cross-site and
	// cross-origin requests that do carry what SvelteKit wants.
	it.each([
		['application/x-www-form-urlencoded'],
		['multipart/form-data; boundary=x'],
		['text/plain']
	])('should reject a cross-origin %s form submission', async (contentType) => {
		const event = createMockEvent({
			method: 'POST',
			pathname: '/projects/new',
			headers: { origin: 'https://evil.example', 'content-type': contentType }
		});
		const resolve = vi.fn(async () => new Response('ok'));

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.status).toBe(403);
		expect(resolve).not.toHaveBeenCalled();
	});

	it('should reject a form submission the browser marks as cross-site even without an Origin', async () => {
		const event = createMockEvent({
			method: 'POST',
			pathname: '/projects/new',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				'sec-fetch-site': 'cross-site'
			}
		});
		const resolve = vi.fn(async () => new Response('ok'));

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.status).toBe(403);
		expect(resolve).not.toHaveBeenCalled();
	});

	it('should allow external webhook receivers without same-origin origin', async () => {
		const event = createMockEvent({
			method: 'POST',
			pathname: '/api/webhooks/issues',
			headers: { origin: 'https://jira.example', 'sec-fetch-site': 'cross-site' }
		});
		const resolve = vi.fn(async () => new Response('ok'));

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.status).toBe(200);
		expect(resolve).toHaveBeenCalledTimes(1);
	});
});

describe('hooks.server.ts — security headers', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should set X-Frame-Options: DENY', async () => {
		const event = createMockEvent({ pathname: '/page' });
		const resolve = createMockResolve(200);

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.headers.get('X-Frame-Options')).toBe('DENY');
	});

	it('should set X-Content-Type-Options: nosniff', async () => {
		const event = createMockEvent({ pathname: '/page' });
		const resolve = createMockResolve(200);

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
	});

	it('should set Referrer-Policy: strict-origin-when-cross-origin', async () => {
		const event = createMockEvent({ pathname: '/page' });
		const resolve = createMockResolve(200);

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
	});

	it('should set X-XSS-Protection: 1; mode=block', async () => {
		const event = createMockEvent({ pathname: '/page' });
		const resolve = createMockResolve(200);

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.headers.get('X-XSS-Protection')).toBe('1; mode=block');
	});

	it('should set all security headers on error responses', async () => {
		const event = createMockEvent({ pathname: '/api/error' });
		const resolve = createMockResolve(500);

		const response = await handle({ event: event as never, resolve: resolve as never });

		expect(response.headers.get('X-Frame-Options')).toBe('DENY');
		expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
		expect(response.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
		expect(response.headers.get('X-XSS-Protection')).toBe('1; mode=block');
	});

	it('should set security headers on static asset paths too', async () => {
		const event = createMockEvent({ pathname: '/_app/immutable/chunk.js' });
		const resolve = createMockResolve(200);

		const response = await handle({ event: event as never, resolve: resolve as never });

		// Security headers should be applied to ALL responses, including static assets
		expect(response.headers.get('X-Frame-Options')).toBe('DENY');
		expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
	});
});
