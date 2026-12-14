import { redirect } from '@sveltejs/kit';
import { sequence, type Handle, type HandleServerError } from '@sveltejs/kit/hooks';
import { building } from '$app/env';
import { auth } from '#lib/server/auth.ts';
import { svelteKitHandler } from 'better-auth/svelte-kit';
import { getTextDirection } from '#lib/paraglide/runtime.js';
import { paraglideMiddleware } from '#lib/paraglide/server.js';
import { checkRateLimit, rateLimitMultiplier } from '#lib/server/rate-limit.ts';
import { logger } from '#lib/server/logger.ts';
import { runMigrations } from '#lib/server/db/migrate.ts';
import { seedAdminUser } from '#lib/server/db/seed.ts';
import { initReportScheduler } from '#lib/server/report-scheduler.ts';
import { cacheStats } from '#lib/server/cache.ts';
import { db } from '#lib/server/db/index.ts';
import { redis } from '#lib/server/redis.ts';
import { user as userTable } from '#lib/server/db/auth.schema.ts';
import { eq } from 'drizzle-orm';
import { redactSecrets } from '#lib/server/secret-redaction.ts';

async function startupWithRetry(maxRetries = 5, baseDelayMs = 2000): Promise<void> {
	for (let attempt = 1; attempt <= maxRetries; attempt++) {
		try {
			await runMigrations();
			await seedAdminUser();
			await initReportScheduler();
			return;
		} catch (err) {
			if (attempt === maxRetries) {
				logger.fatal({ err, attempt }, 'Startup failed after all retries');
				process.exit(1);
			}
			const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
			logger.warn({ err, attempt, nextRetryMs: delayMs }, 'Startup failed, retrying...');
			await new Promise((resolve) => setTimeout(resolve, delayMs));
		}
	}
}

let startupPromise: Promise<void> | null = null;

if (!building) {
	startupPromise = startupWithRetry();

	// Log cache stats every 5 minutes for monitoring
	setInterval(
		() => {
			const stats = cacheStats();
			if (stats.hits + stats.misses > 0) {
				logger.info({ ...stats, hitRate: Math.round(stats.hitRate * 100) + '%' }, 'cache stats');
			}
		},
		5 * 60 * 1000
	).unref();

	// Graceful shutdown — drain connections on SIGTERM/SIGINT
	const shutdown = async (signal: string) => {
		logger.info({ signal }, 'Shutting down gracefully...');
		try {
			if (redis) await redis.quit();
		} catch {
			/* ignore */
		}
		process.exit(0);
	};
	process.on('SIGTERM', () => shutdown('SIGTERM'));
	process.on('SIGINT', () => shutdown('SIGINT'));
}

const handleParaglide: Handle = ({ event, resolve }) =>
	paraglideMiddleware(event.request, ({ locale }) => {
		// The middleware hands back a request with the locale stripped from the URL, but only a URL
		// strategy changes anything and this app picks the language from a cookie, so the original
		// request is the same one. SvelteKit 3 no longer lets a hook replace event.request.
		return resolve(event, {
			transformPageChunk: ({ html }) =>
				html
					.replace('%paraglide.lang%', locale)
					.replace('%paraglide.dir%', getTextDirection(locale))
		});
	});

const handleBetterAuth: Handle = async ({ event, resolve }) => {
	const session = await auth.api.getSession({ headers: event.request.headers });

	if (session) {
		event.locals.session = session.session;
		event.locals.user = session.user;
	}

	// Only let better-auth handle its own API routes
	if (event.url.pathname.startsWith('/api/auth')) {
		return svelteKitHandler({ event, resolve, auth, building });
	}

	// Approval guard: unapproved users can only access /auth/pending and /api/auth
	if (session?.user) {
		const { pathname } = event.url;
		const allowedPaths = ['/auth/pending', '/api/auth', '/_app/', '/favicon', '/shared/'];
		const isAllowed = allowedPaths.some((p) => pathname.startsWith(p));

		if (!isAllowed) {
			const [dbUser] = await db
				.select({ approved: userTable.approved })
				.from(userTable)
				.where(eq(userTable.id, session.user.id));

			if (dbUser && !dbUser.approved) {
				redirect(302, '/auth/pending');
			}
		}
	}

	return resolve(event);
};

/**
 * Rate limiting configuration.
 *
 * Rules are evaluated in order; the FIRST matching rule wins.
 * More specific paths must be listed before broader catch-alls.
 */
interface RateLimitRule {
	/** Returns true when this rule applies to the given pathname + method. */
	match: (pathname: string, method: string) => boolean;
	limit: number;
	apiKeyLimit?: number;
	windowMs: number;
	label: string;
}

const RATE_LIMIT_RULES: RateLimitRule[] = [
	// Auth endpoints — brute-force protection
	{
		label: 'auth:sign-in',
		match: (p) => p === '/api/auth/sign-in',
		limit: 10,
		windowMs: 60_000
	},
	{
		label: 'auth:sign-up',
		match: (p) => p === '/api/auth/sign-up',
		limit: 10,
		windowMs: 60_000
	},
	// File uploads
	{
		label: 'api:attachments',
		match: (p, m) => p === '/api/attachments' && m === 'POST',
		limit: 30,
		apiKeyLimit: 100,
		windowMs: 60_000
	},
	// Bulk operations — matches any /api/<anything>/bulk POST
	{
		label: 'api:bulk',
		match: (p, m) => /^\/api\/[^/]+(?:\/[^/]+)*\/bulk$/.test(p) && m === 'POST',
		limit: 20,
		apiKeyLimit: 60,
		windowMs: 60_000
	},
	// Password change — brute-force protection
	{
		label: 'auth:password',
		match: (p, m) => p.endsWith('/changePassword') && m === 'POST',
		limit: 5,
		windowMs: 60_000
	},
	// Profile/preferences updates
	{
		label: 'api:profile',
		match: (p, m) => p.startsWith('/api/users/me') && (m === 'PUT' || m === 'PATCH'),
		limit: 20,
		windowMs: 60_000
	},
	// Shared report token lookup — prevent enumeration
	{
		label: 'shared:token',
		match: (p) => p.startsWith('/shared/'),
		limit: 30,
		windowMs: 60_000
	},
	// General API catch-all
	{
		label: 'api:general',
		match: (p) => p.startsWith('/api/'),
		limit: 100,
		apiKeyLimit: 300,
		windowMs: 60_000
	}
];

const handleRateLimit: Handle = async ({ event, resolve }) => {
	const { pathname } = new URL(event.request.url);
	const method = event.request.method.toUpperCase();

	const rule = RATE_LIMIT_RULES.find((r) => r.match(pathname, method));

	if (rule) {
		const ip = event.getClientAddress();

		// Lightweight API key detection — full auth happens later in the pipeline
		const authHeader = event.request.headers.get('authorization');
		const isApiKey = authHeader?.startsWith('Bearer tmk_') ?? false;

		const baseLimit = isApiKey && rule.apiKeyLimit ? rule.apiKeyLimit : rule.limit;
		const limit = baseLimit * rateLimitMultiplier();
		const key = isApiKey
			? `${rule.label}:apikey:${pathname.split('/')[2] ?? 'unknown'}`
			: `${rule.label}:${ip}`;

		const result = await checkRateLimit(key, limit, rule.windowMs);

		if (!result.allowed) {
			const retryAfter = result.retryAfter ?? Math.ceil(rule.windowMs / 1000);
			logger.warn({ ip, path: pathname, label: rule.label }, 'rate limited');
			return new Response(JSON.stringify({ error: 'Too Many Requests', retryAfter }), {
				status: 429,
				headers: {
					'Content-Type': 'application/json',
					'Retry-After': String(retryAfter)
				}
			});
		}
	}

	return resolve(event);
};

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SAME_ORIGIN_EXEMPT_PATHS = ['/api/webhooks/issues', '/api/automation/webhook'];

function isApiKeyRequest(request: Request): boolean {
	return request.headers.get('authorization')?.startsWith('Bearer tmk_') ?? false;
}

function isSameOriginExemptPath(pathname: string): boolean {
	return SAME_ORIGIN_EXEMPT_PATHS.some(
		(path) => pathname === path || pathname.startsWith(`${path}/`)
	);
}

function isCrossSiteFetchMetadata(request: Request): boolean {
	return request.headers.get('sec-fetch-site')?.toLowerCase() === 'cross-site';
}

const handleSameOrigin: Handle = async ({ event, resolve }) => {
	const method = event.request.method.toUpperCase();
	if (!UNSAFE_METHODS.has(method)) {
		return resolve(event);
	}

	const { pathname, origin: requestOrigin } = event.url;
	if (isApiKeyRequest(event.request) || isSameOriginExemptPath(pathname)) {
		return resolve(event);
	}

	if (isCrossSiteFetchMetadata(event.request)) {
		logger.warn({ method, path: pathname }, 'Rejected cross-site unsafe request');
		return new Response('Forbidden', { status: 403 });
	}

	const origin = event.request.headers.get('origin');
	if (!origin) {
		return resolve(event);
	}

	let parsedOrigin: URL;
	try {
		parsedOrigin = new URL(origin);
	} catch {
		logger.warn({ method, path: pathname, origin }, 'Rejected unsafe request with invalid origin');
		return new Response('Forbidden', { status: 403 });
	}

	if (parsedOrigin.origin !== requestOrigin) {
		logger.warn({ method, path: pathname, origin }, 'Rejected cross-origin unsafe request');
		return new Response('Forbidden', { status: 403 });
	}

	return resolve(event);
};

const handleSecurityHeaders: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('X-XSS-Protection', '1; mode=block');
	response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
	return response;
};

/** Paths that are excluded from request logging (static assets, health checks). */
const SKIP_LOGGING_PREFIXES = ['/_app/', '/favicon', '/robots.txt', '/health'];

const SLOW_REQUEST_THRESHOLD_MS = 1000;

const handleStartupGate: Handle = async ({ event, resolve }) => {
	if (startupPromise) {
		await startupPromise;
		startupPromise = null;
	}
	return resolve(event);
};

const handleRequestLogging: Handle = async ({ event, resolve }) => {
	const { pathname } = new URL(event.request.url);

	// Assign a unique request ID and expose it on locals for downstream use.
	const requestId = crypto.randomUUID();
	event.locals.requestId = requestId;

	// Skip logging for static assets and health-check endpoints.
	if (SKIP_LOGGING_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
		return resolve(event);
	}

	const start = Date.now();
	const method = event.request.method.toUpperCase();

	const response = await resolve(event);

	const durationMs = Date.now() - start;
	const status = response.status;

	const meta = { requestId, method, path: pathname, status, durationMs };

	if (durationMs > SLOW_REQUEST_THRESHOLD_MS) {
		logger.warn(meta, 'slow request');
	}

	if (status >= 500) {
		logger.error(meta, 'Request completed');
	} else if (status >= 400) {
		logger.warn(meta, 'Request completed');
	} else {
		logger.info(meta, 'Request completed');
	}

	return response;
};

export const handle: Handle = sequence(
	handleStartupGate,
	handleRequestLogging,
	handleParaglide,
	handleSameOrigin,
	handleRateLimit,
	handleBetterAuth,
	handleSecurityHeaders
);

function redactErrorValue(value: unknown, seen = new WeakSet<object>()): unknown {
	if (typeof value === 'string') return redactSecrets(value);
	if (Array.isArray(value)) return value.map((item) => redactErrorValue(item, seen));
	if (!value || typeof value !== 'object') return value;
	if (seen.has(value)) return '[Circular]';
	seen.add(value);

	const redacted: Record<string, unknown> = {};
	for (const [key, child] of Object.entries(value)) {
		redacted[key] = redactErrorValue(child, seen);
	}
	return redacted;
}

function serializeErrorForLog(error: unknown): unknown {
	if (error instanceof Error) {
		const info: Record<string, unknown> = {
			message: redactSecrets(error.message),
			stack: redactSecrets(error.stack ?? ''),
			name: error.name
		};
		if (error.cause)
			info.cause =
				error.cause instanceof Error
					? {
							message: redactSecrets(error.cause.message),
							name: error.cause.name
						}
					: redactErrorValue(error.cause);
		return info;
	}

	// Drizzle and other libs may throw non-Error objects.
	return redactErrorValue(error);
}

export const handleError: HandleServerError = ({ kind, error, event }) => {
	// SvelteKit 3 passes every error here. One raised with error(...) already is the safe body the
	// user gets, and a framework error (404, 405, 413) is a plain status and message. Neither is a
	// fault in the app, so they pass through unchanged and unlogged, as they did before.
	if (kind === 'app' || kind === 'framework') return error;

	const requestId = event.locals?.requestId;

	logger.error(
		{
			requestId,
			method: event.request.method.toUpperCase(),
			path: new URL(event.request.url).pathname,
			status: 500,
			err: serializeErrorForLog(error)
		},
		'Unexpected server error'
	);

	// Return a safe error object that SvelteKit can serialise to the client.
	return { message: 'An unexpected error occurred.' };
};
