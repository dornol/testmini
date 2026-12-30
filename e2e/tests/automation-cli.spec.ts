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
	test.describe.serial('recording into an existing run (--run)', () => {
		const inRun = `${automationKey}-in`;
		const outside = `${automationKey}-out`;
		const runName = `Existing run ${automationKey}`;
		let runPath: string;

		const newCase = async (page: import('@playwright/test').Page, title: string, key: string) => {
			await page.goto(`/projects/${projectId}/test-cases/new`);
			await page.waitForLoadState('networkidle');
			await page.locator('#title').fill(title);
			await page.locator('#automationKey').fill(key);
			await page.locator('form button[type=submit]').click();
			await expect(page).toHaveURL(/\/test-cases\/\d+$/);
		};
		const runNumber = () => runPath.split('/').pop()!;

		test('a run is set up with one of two cases', async ({ page }) => {
			await newCase(page, `In the run ${automationKey}`, inRun);
			await page.goto(`/projects/${projectId}/test-runs/new`);
			await page.waitForLoadState('networkidle');
			await page.locator('#name').fill(runName);
			await page
				.locator('#run-cases')
				.getByRole('checkbox', { name: new RegExp(`In the run ${automationKey}`) })
				.check();
			await page.locator('form button[type=submit]').click();
			await expect(page).toHaveURL(/\/test-runs\/\d+$/);
			runPath = new URL(page.url()).pathname;
			// Created after the run, so it is not part of it.
			await newCase(page, `Outside the run ${automationKey}`, outside);
		});

		test('results land in the run: its case changes, the other case is named, nothing is created', async ({
			page
		}) => {
			const runCount = async () =>
				new Set(
					(await (await page.request.get(`/projects/${projectId}/test-runs`)).text()).match(
						/test-runs\/\d+(?=")/g
					)
				).size;
			const before = await runCount();
			const result = exec(
				['--run', runNumber()],
				[
					{ automationKey: inRun, status: 'FAIL', errorMessage: 'broke in the run' },
					{ automationKey: outside, status: 'PASS' },
					{ automationKey: `${automationKey}-ghost`, status: 'PASS' }
				]
			);
			expect(result.err).toBe('');
			expect(result.code).toBe(0);
			expect(result.out).toContain(`Run ${runNumber()}: 1 matched, 1 unmatched, 1 not in the run`);
			expect(result.out).toContain(`test case is not in the run: ${outside}`);

			// The run holds its one case, now failed, and did not gain the other.
			const csv = await (
				await page.request.get(`/api/projects/${projectId}/test-runs/${runNumber()}/export`)
			).text();
			const rows = csv.split('\n').filter((l) => l.includes('"') || l.includes(','));
			expect(csv).toContain(`In the run ${automationKey}`);
			expect(csv).not.toContain(`Outside the run ${automationKey}`);
			expect(csv).toMatch(new RegExp(`In the run ${automationKey}.*FAIL`));
			expect(rows.length).toBe(2); // header + one execution
			// No other run was made.
			expect(await runCount()).toBe(before);
		});

		test('--strict counts a case that is not in the run, and a completed run is refused', async ({
			page
		}) => {
			const strict = exec(
				['--run', runNumber(), '--strict'],
				[{ automationKey: outside, status: 'PASS' }]
			);
			expect(strict.code).toBe(2);

			const done = await page.request.post(
				`/projects/${projectId}/test-runs/${runNumber()}?/updateRunStatus`,
				{
					form: { status: 'COMPLETED' },
					headers: { 'x-sveltekit-action': 'true', accept: 'application/json' }
				}
			);
			expect((await done.json()).type, 'the run is completed').toBe('success');
			const refused = exec(['--run', runNumber()], [{ automationKey: inRun, status: 'PASS' }]);
			expect(refused.code).toBe(1);
			expect(refused.err).toContain('409');
			expect(refused.err).toContain('completed');

			const missing = exec(['--run', '99999999'], [{ automationKey: inRun, status: 'PASS' }]);
			expect(missing.code).toBe(1);
			expect(missing.err).toContain('404');
		});
	});
});
