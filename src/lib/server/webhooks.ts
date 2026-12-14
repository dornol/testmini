import { db } from '#lib/server/db/index.ts';
import { projectWebhook, webhookDeliveryLog } from '#lib/server/db/schema.ts';
import { eq, and } from 'drizzle-orm';
import { childLogger } from './logger';
import crypto from 'node:crypto';
import { validatePublicHttpUrl } from './url-safety';
import { redactSecrets } from './secret-redaction';

const log = childLogger('webhooks');

export const MAX_RETRIES = 3;
export const RETRY_DELAYS = [1_000, 5_000, 30_000]; // 1s, 5s, 30s
const MAX_RESPONSE_BODY_LENGTH = 4096;

export interface WebhookPayload {
	event: string;
	projectId: number;
	timestamp: string;
	data: Record<string, unknown>;
}

/**
 * Sends webhook notifications to all enabled webhooks for a project that subscribe to the given event.
 * Fire-and-forget: errors are logged but never propagated.
 * Failed deliveries are retried with exponential backoff (1s, 5s, 30s).
 */
export async function sendProjectWebhooks(
	projectId: number,
	event: string,
	data: Record<string, unknown>,
	options: { webhookId?: number } = {}
): Promise<void> {
	try {
		const webhooks = await db
			.select()
			.from(projectWebhook)
			.where(and(eq(projectWebhook.projectId, projectId), eq(projectWebhook.enabled, true)));

		const matching = webhooks.filter((w) =>
			options.webhookId === undefined
				? w.events.length === 0 || w.events.includes(event)
				: w.id === options.webhookId
		);

		if (matching.length === 0) return;

		const payload: WebhookPayload = {
			event,
			projectId,
			timestamp: new Date().toISOString(),
			data
		};

		const body = JSON.stringify(payload);

		await Promise.allSettled(
			matching.map((w) => deliverWithRetry(w.id, w.url, w.secret, event, body))
		);
	} catch (err) {
		log.error(
			{ err: sanitizeWebhookError(err), projectId, event: sanitizeWebhookLogValue(event, null) },
			'Failed to send project webhooks'
		);
	}
}

async function deliverWithRetry(
	webhookId: number,
	url: string,
	secret: string | null,
	event: string,
	body: string
): Promise<void> {
	for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
		const result = await deliverWebhook(url, secret, body);

		// Log to DB
		try {
			await db.insert(webhookDeliveryLog).values({
				webhookId,
				event,
				url: sanitizeWebhookLogValue(url, secret),
				requestBody: sanitizeWebhookLogValue(body, secret),
				statusCode: result.statusCode,
				responseBody:
					result.responseBody === null
						? null
						: sanitizeWebhookLogValue(result.responseBody, secret),
				success: result.success,
				errorMessage:
					result.errorMessage === null
						? null
						: sanitizeWebhookLogValue(result.errorMessage, secret),
				attempt,
				duration: result.duration
			});
		} catch (err) {
			log.error(
				{ err: sanitizeWebhookError(err, secret), webhookId },
				'Failed to save webhook delivery log'
			);
		}

		if (result.success) return;

		// Don't retry on the last attempt
		if (attempt < MAX_RETRIES) {
			await sleep(RETRY_DELAYS[attempt - 1]);
		}
	}
}

interface DeliveryResult {
	success: boolean;
	statusCode: number | null;
	responseBody: string | null;
	errorMessage: string | null;
	duration: number;
}

async function deliverWebhook(
	url: string,
	secret: string | null,
	body: string
): Promise<DeliveryResult> {
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		'User-Agent': 'testmini-webhook/1.0'
	};

	if (secret) {
		const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
		headers['X-Webhook-Signature'] = `sha256=${signature}`;
	}

	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 10_000);
	const start = Date.now();

	try {
		const urlValidation = await validatePublicHttpUrl(url);
		if (!urlValidation.ok) {
			return {
				success: false,
				statusCode: null,
				responseBody: null,
				errorMessage: urlValidation.error ?? 'Unsafe webhook URL',
				duration: Date.now() - start
			};
		}

		const res = await fetch(url, {
			method: 'POST',
			headers,
			body,
			redirect: 'manual',
			signal: controller.signal
		});

		const duration = Date.now() - start;
		let responseBody: string | null = null;
		try {
			responseBody = await res.text();
		} catch {
			// ignore
		}

		const success = res.ok;
		if (!success) {
			log.warn(
				{ url: sanitizeWebhookLogValue(url, secret), status: res.status },
				'Webhook delivery failed'
			);
		}

		return {
			success,
			statusCode: res.status,
			responseBody,
			errorMessage: success ? null : `HTTP ${res.status}`,
			duration
		};
	} catch (err) {
		const duration = Date.now() - start;
		const errorMessage = sanitizeWebhookLogValue(
			err instanceof Error ? err.message : String(err),
			secret
		);
		log.warn(
			{ err: { message: errorMessage }, url: sanitizeWebhookLogValue(url, secret) },
			'Webhook delivery error'
		);

		return {
			success: false,
			statusCode: null,
			responseBody: null,
			errorMessage,
			duration
		};
	} finally {
		clearTimeout(timeout);
	}
}

function sanitizeWebhookLogValue(value: string, secret: string | null): string {
	const redacted = redactSecrets(value, [secret]);
	return redacted.length > MAX_RESPONSE_BODY_LENGTH
		? redacted.slice(0, MAX_RESPONSE_BODY_LENGTH)
		: redacted;
}

function sanitizeWebhookError(
	err: unknown,
	secret: string | null = null
): { message: string; name?: string } | string {
	if (err instanceof Error) {
		return {
			name: err.name,
			message: sanitizeWebhookLogValue(err.message, secret)
		};
	}

	return sanitizeWebhookLogValue(String(err), secret);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
