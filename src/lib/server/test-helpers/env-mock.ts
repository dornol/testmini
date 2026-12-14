import { variables } from '../../../env.ts';

type Source = Record<string, string | undefined>;

/**
 * Stands in for `$app/env/private` in a test: `vi.mock('$app/env/private', async () =>
 * (await import('#lib/server/test-helpers/env-mock.ts')).envModule(() => mockEnv))`.
 *
 * Every variable the app declares in `src/env.ts` is exported, and each read looks at the source
 * again, so a test can change a value between calls (`mockEnv.S3_BUCKET = 'x'`) and the code
 * under test sees it, as it did with the old dynamic `env` object. Pass a function when the test
 * replaces the whole object.
 */
export function envModule(source: Source | (() => Source)) {
	const read = () => (typeof source === 'function' ? source() : source);
	const module: Source = {};
	for (const name of Object.keys(variables)) {
		Object.defineProperty(module, name, { enumerable: true, get: () => read()[name] });
	}
	return module;
}
