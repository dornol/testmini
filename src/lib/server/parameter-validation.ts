import { badRequest } from '#lib/server/errors.ts';
import { validateRequestBody } from '#lib/server/id-list-validation.ts';

const MAX_PARAMETER_NAME_LENGTH = 200;
const CONTROL_CHAR_PATTERN = /[\x00-\x1F\x7F]/;
const CREATE_PARAMETER_FIELDS = new Set(['name']);
const UPDATE_PARAMETER_FIELDS = new Set(['name', 'orderIndex']);

type ParameterInput = {
	name?: string;
	orderIndex?: number;
};

type CreateParameterInput = ParameterInput & { name: string };

export function validateCreateParameterInput(body: unknown): CreateParameterInput | Response {
	const recordOrError = validateRequestBody(body);
	if (recordOrError instanceof Response) return recordOrError;
	const fieldError = validateParameterKeys(recordOrError, CREATE_PARAMETER_FIELDS);
	if (fieldError) return fieldError;

	const name = validateParameterName(recordOrError.name, 'Parameter name is required');
	if (name instanceof Response) return name;

	return { name };
}

export function validateUpdateParameterInput(body: unknown): ParameterInput | Response {
	const recordOrError = validateRequestBody(body);
	if (recordOrError instanceof Response) return recordOrError;
	const fieldError = validateParameterKeys(recordOrError, UPDATE_PARAMETER_FIELDS);
	if (fieldError) return fieldError;

	const input: ParameterInput = {};
	if (recordOrError.name !== undefined) {
		const name = validateParameterName(recordOrError.name, 'Parameter name cannot be empty');
		if (name instanceof Response) return name;
		input.name = name;
	}

	if (recordOrError.orderIndex !== undefined) {
		const orderIndex = validateNonNegativeInteger(recordOrError.orderIndex, 'orderIndex');
		if (orderIndex instanceof Response) return orderIndex;
		input.orderIndex = orderIndex;
	}
	if (Object.keys(input).length === 0) {
		return badRequest('No fields to update');
	}

	return input;
}

function validateParameterKeys(
	body: Record<string, unknown>,
	allowedFields: Set<string>
): Response | null {
	if (Object.keys(body).some((key) => !allowedFields.has(key))) {
		return badRequest('Invalid parameter field');
	}
	return null;
}

function validateParameterName(value: unknown, emptyMessage: string): string | Response {
	if (typeof value !== 'string' || value.trim().length === 0) {
		return badRequest(emptyMessage);
	}
	const name = value.trim();
	if (CONTROL_CHAR_PATTERN.test(name)) {
		return badRequest('Parameter name must not contain control characters');
	}
	if (name.length > MAX_PARAMETER_NAME_LENGTH) {
		return badRequest(`Parameter name must be ${MAX_PARAMETER_NAME_LENGTH} characters or less`);
	}
	return name;
}

function validateNonNegativeInteger(value: unknown, label: string): number | Response {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
		return badRequest(`${label} must be a non-negative integer`);
	}
	return value;
}
