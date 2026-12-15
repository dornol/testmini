import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/auth.fixture';

/**
 * A test run with hundreds of executions.
 *
 * The run detail and the execution screen list every row of a run, so what has to hold at this
 * size is the load time, that every row is reachable, that a result can still be recorded on a far
 * row, and that the layout and accessibility hold on a phone and on a desktop.
 */
test.describe.serial('A run with 400 executions', () => {
	const COUNT = 400;
	const key = randomUUID().slice(0, 8);
	const title = (n: number) => `Run case ${String(n).padStart(3, '0')} ${key}`;
	let projectId: number;
	let runUrl: string;

	test.beforeAll(async ({ request, baseURL }) => {
		test.setTimeout(240_000);
		const project = await request.post('/api/projects', { data: { name: `Large run ${key}` } });
		expect(project.ok()).toBe(true);
		projectId = (await project.json()).data.id;
		const rows = Array.from(
			{ length: COUNT },
			(_, i) => `"${title(i + 1)}","MEDIUM","","Expected"`
		);
		const csv = ['title,priority,precondition,expectedResult', ...rows].join('\n');
		const imported = await request.post(`/api/projects/${projectId}/test-cases/import`, {
			multipart: { file: { name: 'run.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) } },
			headers: { origin: baseURL! }
		});
		expect((await imported.json()).imported).toBe(COUNT);
	});

	test.afterAll(async ({ request }) => {
		if (projectId) await request.delete(`/api/projects/${projectId}`);
	});

	test('a run is created with every case selected', async ({ page }) => {
		test.setTimeout(120_000);
		await page.goto(`/projects/${projectId}/test-runs/new`);
		await page.waitForLoadState('networkidle');
		await page.fill('#name', `Large run ${key}`);
		await page.locator('#run-cases').getByRole('checkbox').first().check();
		await page.locator('form button[type=submit]').click();
		await expect(page).toHaveURL(/\/test-runs\/\d+$/, { timeout: 60_000 });
		runUrl = new URL(page.url()).pathname;
	});

	// Phone width turns the table into cards, so count rows by their checkbox, which is there in both.
	const drawn = (page: Page) => page.getByRole('checkbox', { name: /^TC-\d+ / });
	const rows = (page: Page) => page.locator('tr').filter({ hasText: /TC-\d+/ });

	/** The table scrolls inside its own box: put the last row in view. */
	async function scrollToEnd(page: Page) {
		await page.evaluate(() => {
			const row = [...document.querySelectorAll('tr')].find((r) => r.textContent?.includes('TC-'))!;
			let box = row.parentElement;
			while (
				box &&
				!(
					box.scrollHeight > box.clientHeight + 5 &&
					/(auto|scroll)/.test(getComputedStyle(box).overflowY)
				)
			)
				box = box.parentElement;
			if (box) box.scrollTop = box.scrollHeight;
		});
	}

	for (const width of [375, 1440])
		test(`${width}px: all 400 executions are counted and reachable, the layout holds`, async ({
			page
		}) => {
			test.setTimeout(120_000);
			await page.setViewportSize({ width, height: 900 });
			const started = Date.now();
			await page.goto(runUrl);
			await expect(drawn(page).first()).toBeVisible();
			expect(Date.now() - started, 'time until the first rows are on screen').toBeLessThan(8000);

			await expect(page.getByText('400개의 실행 표시 중')).toBeVisible();
			await expect(page.getByText('대기: 400')).toBeVisible();
			const count = await drawn(page).count();
			test.info().annotations.push({ type: `rows-drawn-${width}px`, description: String(count) });
			if (width >= 768) {
				// The table windows its rows: 400 are never all in the page.
				expect(count, 'rows drawn in the table').toBeLessThan(80);
			} else {
				// The phone list draws every card (no windowing): the last one must still be there.
				expect(count, 'cards drawn in the phone list').toBe(COUNT);
				await drawn(page).last().scrollIntoViewIfNeeded();
				await expect(drawn(page).last()).toBeInViewport();
			}

			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth - document.documentElement.clientWidth
				)
			).toBeLessThanOrEqual(0);
			const audit = await new AxeBuilder({ page })
				.include('main')
				.withTags(['wcag2a', 'wcag2aa'])
				.analyze();
			expect(
				audit.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))
			).toEqual([]);
		});

	test('the last row is reachable and a result recorded there is counted and kept', async ({
		page
	}) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(runUrl);
		await page.getByRole('button', { name: '런 시작' }).click({ timeout: 20_000 });
		await expect(page.getByText('진행 중').first()).toBeVisible({ timeout: 15_000 });

		const last = rows(page).filter({ hasText: 'TC-0400' });
		await expect(async () => {
			await scrollToEnd(page);
			await expect(last).toHaveCount(1, { timeout: 1000 });
		}).toPass({ timeout: 15_000 });
		await last.getByRole('button', { name: '대기' }).click();
		await page.getByRole('menuitem', { name: '합격' }).click();

		await expect(page.getByText('합격: 1')).toBeVisible();
		await expect(page.getByText('대기: 399')).toBeVisible();

		await page.reload();
		await expect(page.getByText('합격: 1')).toBeVisible();
		await expect(async () => {
			await scrollToEnd(page);
			await expect(
				rows(page).filter({ hasText: 'TC-0400' }).getByRole('button', { name: '합격' })
			).toBeVisible({
				timeout: 1000
			});
		}).toPass({ timeout: 15_000 });
	});
});
