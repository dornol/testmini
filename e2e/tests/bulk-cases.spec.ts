import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '../fixtures/auth.fixture';

/**
 * A project with a thousand test cases.
 *
 * The list is paged (100 per page, 200 at most), so the whole set is never in the page at once.
 * What has to hold at this size: the first page appears quickly, the paging controls reach every
 * case up to the last one, a search finds a case on a far page, the notice about the paged view
 * is shown, and the layout and accessibility hold on a phone and on a desktop.
 */
test.describe.serial('A thousand test cases', () => {
	const COUNT = 1000;
	const key = randomUUID().slice(0, 8);
	const title = (n: number) => `Bulk case ${String(n).padStart(4, '0')} ${key}`;
	let projectId: number;

	test.beforeAll(async ({ request, baseURL }) => {
		test.setTimeout(240_000);
		const project = await request.post('/api/projects', { data: { name: `Bulk cases ${key}` } });
		expect(project.ok()).toBe(true);
		projectId = (await project.json()).data.id;

		const rows = Array.from(
			{ length: COUNT },
			(_, i) => `"${title(i + 1)}","MEDIUM","","Expected ${i + 1}"`
		);
		const csv = ['title,priority,precondition,expectedResult', ...rows].join('\n');
		const imported = await request.post(`/api/projects/${projectId}/test-cases/import`, {
			multipart: { file: { name: 'bulk.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) } },
			headers: { origin: baseURL! }
		});
		expect(imported.ok()).toBe(true);
		expect((await imported.json()).imported).toBe(COUNT);
	});

	test.afterAll(async ({ request }) => {
		if (projectId) await request.delete(`/api/projects/${projectId}`);
	});

	for (const width of [375, 1440]) {
		test(`${width}px: the first page is quick, paging reaches the last case, the layout holds`, async ({
			page
		}) => {
			test.setTimeout(120_000);
			await page.setViewportSize({ width, height: 900 });
			const rows = page.getByRole('checkbox', { name: /TC-\d+/ });
			const started = Date.now();
			await page.goto(`/projects/${projectId}/test-cases`);
			await expect(rows.first()).toBeVisible();
			const elapsed = Date.now() - started;
			test.info().annotations.push({ type: 'first-page-ms', description: String(elapsed) });
			expect(elapsed, 'time until the first rows are on screen').toBeLessThan(8000);

			await expect(rows).toHaveCount(100);
			await expect(page.getByText(title(1), { exact: false }).first()).toBeVisible();
			await expect(page.getByText(/페이지네이션 보기 \(총 1000개/)).toBeVisible();
			await expect(page.getByText('1 / 10')).toBeVisible();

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

			// Next page: the cases 101 to 200, and the URL says which page this is.
			await page.getByRole('link', { name: '다음' }).first().click();
			await expect(page).toHaveURL(/page=2/);
			await expect(page.getByText(title(101), { exact: false }).first()).toBeVisible();
			await expect(page.getByText(title(100), { exact: false })).toHaveCount(0);
			await expect(page.getByRole('link', { name: '이전' }).first()).toBeVisible();

			// The last page ends at the last case, and there is no next page.
			await page.goto(`/projects/${projectId}/test-cases?page=10`);
			await expect(rows).toHaveCount(100);
			await expect(page.getByText(title(1000), { exact: false }).first()).toBeVisible();
			await expect(page.getByText('10 / 10')).toBeVisible();
			// The link stays in place but is disabled, for a screen reader too.
			await expect(page.getByRole('link', { name: '다음' }).first()).toHaveAttribute(
				'aria-disabled',
				'true'
			);
		});

		test(`${width}px: a search finds a case on a far page, and 200 per page also holds`, async ({
			page
		}) => {
			test.setTimeout(120_000);
			await page.setViewportSize({ width, height: 900 });
			const rows = page.getByRole('checkbox', { name: /TC-\d+/ });

			await page.goto(`/projects/${projectId}/test-cases`);
			await expect(rows.first()).toBeVisible();
			const search = page.getByLabel('제목 또는 키로 검색...');
			// An input before hydration finishes is dropped, so type until the list narrows.
			await expect(async () => {
				await search.fill(title(777));
				await expect(rows).toHaveCount(1, { timeout: 2500 });
			}).toPass({ timeout: 20_000 });
			await expect(page.getByText(title(777), { exact: false }).first()).toBeVisible();

			const started = Date.now();
			await page.goto(`/projects/${projectId}/test-cases?limit=200`);
			await expect(rows).toHaveCount(200);
			expect(Date.now() - started, 'time until 200 rows are on screen').toBeLessThan(10_000);
			await page.getByText(title(200), { exact: false }).first().scrollIntoViewIfNeeded();
			await expect(page.getByText(title(200), { exact: false }).first()).toBeInViewport();
		});
	}
});
