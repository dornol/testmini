import type { RequestHandler } from './$types';
import { json } from '@sveltejs/kit';
import { badRequest, payloadTooLarge, MAX_WEBHOOK_BODY_SIZE } from '#lib/server/errors.ts';
import { db } from '#lib/server/db/index.ts';
import { issueLink, issueTrackerConfig, testCase } from '#lib/server/db/schema.ts';
import { eq, and, or, inArray } from 'drizzle-orm';
import { childLogger } from '#lib/server/logger.ts';
import crypto from 'node:crypto';
import { readRequestText } from '#lib/server/auth-utils.ts';
import { parseContentLengthHeader } from '#lib/server/request-size.ts';
import { redactSecrets } from '#lib/server/secret-redaction.ts';

const log = childLogger('issue-webhook');
const MAX_ACTION_LENGTH = 100;
const MAX_STATE_LENGTH = 100;
const MAX_ISSUE_URL_LENGTH = 2_000;
const MAX_REPO_KEY_LENGTH = 500;

// ── Types ───────────────────────────────────────────────

interface GitHubIssuePayload {
	action: string;
	issue: {
		number: number;
		state: string;
		title: string;
		html_url: string;
	};
	repository: {
		full_name: string;
	};
}

interface GitLabIssuePayload {
	object_kind: 'issue';
	object_attributes: {
		iid: number;
		state: string;
		title: string;
		url: string;
		action: string;
	};
	project: {
		id: number;
		path_with_namespace: string;
		web_url: string;
	};
}

interface GiteaIssuePayload {
	action: string;
	number: number;
	issue: {
		number: number;
		state: string;
		title: string;
		html_url: string;
	};
	repository: {
		full_name: string;
	};
}

interface ParsedEvent {
	provider: 'GITHUB' | 'GITLAB' | 'GITEA';
	action: string;
	issueNumber: number;
	issueState: string;
	issueUrl: string;
	repoKey: string;
}

// ── Helpers ─────────────────────────────────────────────

function verifySignature(
	secret: string,
	body: string,
	signatureHeader: string | null,
	algorithm: 'sha256' | 'sha1' = 'sha256'
): boolean {
	if (!signatureHeader) return false;

	// GitHub: sha256=<hex>, GitLab: just token comparison, Gitea: sha256=<hex>
	const expected = crypto.createHmac(algorithm, secret).update(body).digest('hex');
	const prefix = `${algorithm}=`;

	const provided = signatureHeader.startsWith(prefix)
		? signatureHeader.slice(prefix.length)
		: signatureHeader;

	try {
		return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(provided, 'hex'));
	} catch {
		return false;
	}
}

function timingSafeStringEqual(expected: string, provided: string | null): boolean {
	if (provided === null) return false;

	const expectedBuffer = Buffer.from(expected);
	const providedBuffer = Buffer.from(provided);
	if (expectedBuffer.length !== providedBuffer.length) return false;

	return crypto.timingSafeEqual(expectedBuffer, providedBuffer);
}

function safeString(value: unknown, field: string, maxLength: number): string {
	if (typeof value !== 'string' || !value.trim()) {
		throw new Error(`${field} must be a non-empty string`);
	}
	const trimmed = value.trim();
	if (trimmed.length > maxLength) {
		throw new Error(`${field} is too long`);
	}
	return trimmed;
}

function safePositiveInteger(value: unknown, field: string): number {
	if (!Number.isSafeInteger(value) || typeof value !== 'number' || value <= 0) {
		throw new Error(`${field} must be a positive safe integer`);
	}
	return value;
}

function parseEvent(request: Request, body: unknown): ParsedEvent | null {
	const githubEvent = request.headers.get('x-github-event');
	const gitlabEvent = request.headers.get('x-gitlab-event');
	const giteaEvent = request.headers.get('x-gitea-event');

	if (githubEvent === 'issues') {
		const p = body as GitHubIssuePayload;
		if (!p.issue || !p.repository) return null;
		return {
			provider: 'GITHUB',
			action: safeString(p.action, 'action', MAX_ACTION_LENGTH),
			issueNumber: safePositiveInteger(p.issue.number, 'issue.number'),
			issueState: safeString(p.issue.state, 'issue.state', MAX_STATE_LENGTH),
			issueUrl: safeString(p.issue.html_url, 'issue.html_url', MAX_ISSUE_URL_LENGTH),
			repoKey: safeString(p.repository.full_name, 'repository.full_name', MAX_REPO_KEY_LENGTH)
		};
	}

	if (gitlabEvent === 'Issue Hook' || (body as GitLabIssuePayload).object_kind === 'issue') {
		const p = body as GitLabIssuePayload;
		if (!p.object_attributes || !p.project) return null;
		return {
			provider: 'GITLAB',
			action: safeString(p.object_attributes.action, 'object_attributes.action', MAX_ACTION_LENGTH),
			issueNumber: safePositiveInteger(p.object_attributes.iid, 'object_attributes.iid'),
			issueState: safeString(
				p.object_attributes.state,
				'object_attributes.state',
				MAX_STATE_LENGTH
			),
			issueUrl: safeString(p.object_attributes.url, 'object_attributes.url', MAX_ISSUE_URL_LENGTH),
			repoKey: String(safePositiveInteger(p.project.id, 'project.id'))
		};
	}

	if (giteaEvent === 'issues') {
		const p = body as GiteaIssuePayload;
		if (!p.issue || !p.repository) return null;
		return {
			provider: 'GITEA',
			action: safeString(p.action, 'action', MAX_ACTION_LENGTH),
			issueNumber: safePositiveInteger(p.issue.number, 'issue.number'),
			issueState: safeString(p.issue.state, 'issue.state', MAX_STATE_LENGTH),
			issueUrl: safeString(p.issue.html_url, 'issue.html_url', MAX_ISSUE_URL_LENGTH),
			repoKey: safeString(p.repository.full_name, 'repository.full_name', MAX_REPO_KEY_LENGTH)
		};
	}

	return null;
}

function stateToCategory(state: string): 'open' | 'done' {
	return state === 'closed' ? 'done' : 'open';
}

function sanitizeIssueWebhookError(err: unknown): { message: string; name?: string } | string {
	if (err instanceof Error) {
		return {
			name: err.name,
			message: redactSecrets(err.message)
		};
	}

	return redactSecrets(String(err));
}

// ── Handler ─────────────────────────────────────────────

export const POST: RequestHandler = async ({ request }) => {
	let contentLength: number | null;
	try {
		contentLength = parseContentLengthHeader(request);
	} catch {
		return badRequest('Invalid content-length header');
	}
	if (contentLength !== null && contentLength > MAX_WEBHOOK_BODY_SIZE) {
		return payloadTooLarge();
	}

	// Read raw body for signature verification
	let rawBody: string;
	try {
		rawBody = await readRequestText(request, MAX_WEBHOOK_BODY_SIZE);
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err && err.status === 413) {
			return payloadTooLarge();
		}
		throw err;
	}

	let body: unknown;
	try {
		body = JSON.parse(rawBody);
	} catch {
		return badRequest('Invalid JSON');
	}

	// Ping events (webhook setup verification)
	if (
		request.headers.get('x-github-event') === 'ping' ||
		request.headers.get('x-gitea-event') === 'ping' ||
		request.headers.get('x-gitlab-event') === 'ping'
	) {
		return json({ received: true, message: 'Ping acknowledged' });
	}

	let event: ParsedEvent | null;
	try {
		event = parseEvent(request, body);
	} catch (err) {
		log.warn({ err: sanitizeIssueWebhookError(err) }, 'Invalid issue webhook payload');
		return badRequest('Invalid issue webhook payload');
	}
	if (!event) {
		return json({ received: true, message: 'Event type not handled' });
	}

	// Find matching issue tracker configs for this provider + repoKey
	const configs = await db
		.select()
		.from(issueTrackerConfig)
		.where(
			and(
				eq(issueTrackerConfig.provider, event.provider),
				eq(issueTrackerConfig.enabled, true),
				eq(issueTrackerConfig.projectKey, event.repoKey)
			)
		);

	if (configs.length === 0) {
		log.debug(
			{ provider: event.provider, repoKey: event.repoKey },
			'No matching issue tracker config'
		);
		return json({ received: true, matched: 0 });
	}

	let totalUpdated = 0;
	const retestCaseIdsByProject = new Map<number, Set<number>>();

	for (const config of configs) {
		if (!config.webhookSecret) {
			log.warn(
				{ projectId: config.projectId, provider: event.provider },
				'Skipping issue webhook config without a webhook secret'
			);
			continue;
		}

		// Verify webhook signature if secret is configured
		let valid = false;
		if (event.provider === 'GITHUB') {
			valid = verifySignature(
				config.webhookSecret,
				rawBody,
				request.headers.get('x-hub-signature-256')
			);
		} else if (event.provider === 'GITEA') {
			// Gitea uses X-Gitea-Signature with HMAC-SHA256 (hex, no prefix)
			const sig = request.headers.get('x-gitea-signature');
			const expected = crypto
				.createHmac('sha256', config.webhookSecret)
				.update(rawBody)
				.digest('hex');
			try {
				valid = sig
					? crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(sig, 'hex'))
					: false;
			} catch {
				valid = false;
			}
		} else if (event.provider === 'GITLAB') {
			// GitLab uses X-Gitlab-Token (plain token comparison)
			valid = timingSafeStringEqual(config.webhookSecret, request.headers.get('x-gitlab-token'));
		}

		if (!valid) {
			log.warn(
				{ projectId: config.projectId, provider: event.provider },
				'Webhook signature verification failed'
			);
			continue;
		}

		// Find matching issue links by URL pattern or external key
		const externalKey = `#${event.issueNumber}`;
		const links = await db
			.select()
			.from(issueLink)
			.where(
				and(
					eq(issueLink.projectId, config.projectId),
					eq(issueLink.provider, event.provider),
					or(eq(issueLink.externalUrl, event.issueUrl), eq(issueLink.externalKey, externalKey))
				)
			);

		if (links.length === 0) continue;

		const linkIds = links.map((l) => l.id);
		const updatedLinks = await db
			.update(issueLink)
			.set({
				status: event.issueState,
				statusSyncedAt: new Date()
			})
			.where(and(eq(issueLink.projectId, config.projectId), inArray(issueLink.id, linkIds)))
			.returning({ id: issueLink.id, testCaseId: issueLink.testCaseId });

		totalUpdated += updatedLinks.length;

		// Track test cases that need retesting when issue is resolved
		if (stateToCategory(event.issueState) === 'done') {
			for (const link of updatedLinks) {
				if (link.testCaseId) {
					const ids = retestCaseIdsByProject.get(config.projectId) ?? new Set<number>();
					ids.add(link.testCaseId);
					retestCaseIdsByProject.set(config.projectId, ids);
				}
			}
		}
	}

	// Mark linked test cases as retest needed
	let retestMarked = 0;
	for (const [projectId, caseIds] of retestCaseIdsByProject) {
		const ids = [...caseIds];
		if (ids.length === 0) continue;
		const updatedCases = await db
			.update(testCase)
			.set({ retestNeeded: true })
			.where(and(eq(testCase.projectId, projectId), inArray(testCase.id, ids)))
			.returning({ id: testCase.id });
		retestMarked += updatedCases.length;
	}

	log.info(
		{
			provider: event.provider,
			issueNumber: event.issueNumber,
			state: event.issueState,
			updated: totalUpdated,
			retestMarked
		},
		'Issue webhook processed'
	);

	return json({
		received: true,
		updated: totalUpdated,
		retestMarked
	});
};
