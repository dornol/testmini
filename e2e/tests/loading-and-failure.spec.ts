import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/auth.fixture';

/**
 * A slow page change and a failing one, on real pages in a real browser.
 *
 * The data of a page is fetched when the user follows a link. While that takes long a progress
 * bar must say so (and say it to a screen reader), and when the request fails the user must
 * still reach the page: SvelteKit falls back to loading it from the server. The error screen with
 * its retry button only appears when the server itself fails to render, which a browser test
 * cannot cause; that part is covered by the component test of the error page.
 */
const PAGES = [
	{ name: 'test runs', path: 'test-runs', heading: '테스트 런' },
	{ name: 'test cases', path: 'test-cases', heading: '테스트 케이스' },
	{ name: 'releases', path: 'releases', heading: '릴리스' },
	{ name: 'reports', path: 'reports', heading: '리포트' }
] as const;

test.describe.serial('Slow and failing page changes', () => {
	const key = randomUUID().slice(0, 8);
	let projectId: number;

	test.beforeAll(async ({ request }) => {
		const project = await request.post('/api/projects', { data: { name: `Failure ${key}` } });
		expect(project.ok()).toBe(true);
		projectId = (await project.json()).data.id;
	});

	test.afterAll(async ({ request }) => {
		if (projectId) await request.delete(`/api/projects/${projectId}`);
	});

	/** Follows a link the way a user does: SvelteKit turns the click into a client-side change. */
	async function follow(page: Page, path: string) {
		await page.evaluate((href) => {
			const link = document.createElement('a');
			link.href = href;
			link.id = 'e2e-link';
			link.textContent = 'go';
			document.body.appendChild(link);
			link.click();
		}, path);
	}

	/** Waits until the app can handle a click as a client-side change (hydration finished). */
	async function ready(page: Page) {
		await page.goto(`/projects/${projectId}`);
		await expect(page.getByRole('main')).toBeVisible();
		// No event says that hydration is done; a click earlier is a plain page load.
		await page.waitForTimeout(800);
	}

	for (const width of [375, 1440])
		for (const target of PAGES) {
			test(`${width}px ${target.name}: a slow load shows a progress bar that a screen reader hears`, async ({
				page
			}) => {
				await page.setViewportSize({ width, height: 800 });
				await page.route(`**/${target.path}/__data.json*`, async (route) => {
					await new Promise((resolve) => setTimeout(resolve, 2000));
					await route.continue();
				});
				await ready(page);
				await follow(page, `/projects/${projectId}/${target.path}`);
				const bar = page.getByRole('progressbar', { name: '로딩 중...' });
				await expect(bar).toBeVisible({ timeout: 1800 });
				// The old page stays on screen and usable while waiting.
				await expect(page.getByRole('main')).toBeVisible();
				await expect(page).toHaveURL(new RegExp(`/${target.path}$`), { timeout: 10_000 });
				await expect(
					page.getByRole('heading', { level: 2, name: target.heading, exact: true })
				).toBeVisible();
				await expect(bar).toBeHidden();
			});

			test(`${width}px ${target.name}: when the data request fails the page is still reached`, async ({
				page
			}) => {
				await page.setViewportSize({ width, height: 800 });
				let failed = 0;
				await page.route(`**/${target.path}/__data.json*`, async (route) => {
					failed++;
					await route.fulfill({
						status: 500,
						contentType: 'application/json',
						body: JSON.stringify({ message: 'database exploded' })
					});
				});
				await ready(page);
				await follow(page, `/projects/${projectId}/${target.path}`);

				// SvelteKit answers a failed client-side change by loading the page from the server, so
				// the user ends up on the real page and not on an error screen.
				await expect(
					page.getByRole('heading', { level: 2, name: target.heading, exact: true })
				).toBeVisible({ timeout: 15_000 });
				expect(failed, 'the data request was really made and failed').toBeGreaterThan(0);
				await expect(page).toHaveURL(new RegExp(`/${target.path}$`));
				await expect(page.getByText('database exploded')).toHaveCount(0);
				await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);

				const overflow = await page.evaluate(
					() => document.documentElement.scrollWidth - document.documentElement.clientWidth
				);
				expect(overflow).toBeLessThanOrEqual(0);
				const audit = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
				expect(
					audit.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))
				).toEqual([]);
			});
		}
});
