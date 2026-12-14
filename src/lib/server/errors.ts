export function badRequest(msg: string) {
	return Response.json({ error: msg }, { status: 400 });
}

export function unauthorized(msg: string) {
	return Response.json({ error: msg }, { status: 401 });
}

export function forbidden(msg: string) {
	return Response.json({ error: msg }, { status: 403 });
}

export function notFound(msg: string) {
	return Response.json({ error: msg }, { status: 404 });
}

export function conflict(msg: string) {
	return Response.json({ error: msg }, { status: 409 });
}

export function validationError(msg: string, details: Record<string, string[]>) {
	return Response.json({ error: msg, details }, { status: 400 });
}

export function payloadTooLarge(msg = 'Request body must not exceed 1MB') {
	return Response.json({ error: msg }, { status: 413 });
}

/** Maximum allowed webhook request body size in bytes (1 MB). */
export const MAX_WEBHOOK_BODY_SIZE = 1024 * 1024;
