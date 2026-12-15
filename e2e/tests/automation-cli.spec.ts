import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { test, expect } from '../fixtures/auth.fixture';

/**
 * scripts/testmini-exec.mjs against the real server: the run it creates, the exit codes, and
 * what it prints when the key is wrong.
 */
test.describe.serial('Result upload script', () => {
	const automationKey = `cli-${randomUUID().slice(0, 8)}`;
	let projectId: number;
	let apiKey: string;

	function exec(args: string[], input: unknown, key = apiKey) {
		const run = spawnSync(process.execPath, ['scripts/testmini-exec.mjs', ...args, '--file', '-'], {
			input: JSON.stringify(input),
			encoding: 'utf8',
			env: {
				PATH: process.env.PATH,
				TESTMINI_URL: new URL(test.info().project.use.baseURL ?? 'http://localhost:5173').origin,
				TESTMINI_API_KEY: key
			}
		});
		return { code: run.status, out: run.stdout, err: run.stderr };
	}

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: 'e2e/.auth-storage.json' });
		const page = await context.newPage();
		const project = await page.request.post('/api/projects', {
			data: { name: `Upload script ${automationKey}` }
		});
		expect(project.ok()).toBe(true);
		projectId = (await project.json()).data.id;

		await page.goto(`/projects/${projectId}/test-cases/new`);
		await page.waitForLoadState('networkidle');
		await page.locator('#title').fill('Case reported by the script');
		await page.locator('#automationKey').fill(automationKey);
		await page.locator('form button[type=submit]').click();
		await expect(page).toHaveURL(/\/test-cases\/\d+$/);

		const created = await page.request.post(`/api/projects/${projectId}/api-keys`, {
			data: { name: 'upload script' }
		});
		expect(created.status()).toBe(201);
		apiKey = (await created.json()).key;
		await context.close();
	});

	test('creates a run, matches the case and reports the key that matched nothing', async ({
		page
	}) => {
		const result = exec(
			['--name', `Script run ${automationKey}`],
			[
				{ automationKey, status: 'PASS', duration: 120 },
				{ automationKey: `${automationKey}-ghost`, status: 'FAIL', errorMessage: 'boom' }
			]
		);
		expect(result.err).toBe('');
		expect(result.code).toBe(0);
		expect(result.out).toMatch(/^Run \d+: 1 matched, 1 unmatched$/m);
		expect(result.out).toContain(`no test case for automation key: ${automationKey}-ghost`);

		await page.goto(`/projects/${projectId}/test-runs`);
		await expect(page.getByText(`Script run ${automationKey}`)).toBeVisible();
	});

	test('--strict turns an unmatched key into exit code 2 after the run was still created', () => {
		const result = exec(
			['--strict'],
			[{ automationKey: `${automationKey}-ghost`, status: 'SKIP' }]
		);
		expect(result.code).toBe(2);
		expect(result.out).toContain('0 matched, 1 unmatched');
	});

	test('a wrong key fails with 401 and never prints a key', () => {
		const wrong = 'tmk_' + 'a'.repeat(32);
		const result = exec([], [{ automationKey, status: 'PASS' }], wrong);
		expect(result.code).toBe(1);
		expect(result.err).toContain('401');
		expect(result.out + result.err).not.toContain(wrong);
		expect(result.out + result.err).not.toContain(apiKey);
	});
});
