import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/auth.fixture';

/**
 * Toasts: the success one after a request for review and the error one when the request fails.
 *
 * The automatic sweeps never see them because they disappear. Here each is triggered on a phone
 * and at 200% zoom, in both languages and themes, and must stay inside the screen, pass axe
 * (colour contrast included), be announced to screen readers and go away by itself.
 */
const TOAST = '[data-sonner-toast]';

const VARIANTS = [
	{ name: 'ko light 375px', locale: 'ko', scheme: 'light', width: 375, height: 800 },
	{ name: 'en dark 375px', locale: 'en', scheme: 'dark', width: 375, height: 800 },
	{ name: 'ko dark 200% zoom', locale: 'ko', scheme: 'dark', width: 640, height: 450 },
	{ name: 'en light 200% zoom', locale: 'en', scheme: 'light', width: 640, height: 450 }
] as const;

const TEXT = {
	ko: { submit: '검토 요청', ok: '검토가 요청되었습니다' },
	en: { submit: 'Submit for Review', ok: 'Submitted for review' }
};

test.describe.serial('Toasts', () => {
	const key = randomUUID().slice(0, 8);
	let projectId: number;
	const caseIds: number[] = [];

	test.beforeAll(async ({ request, baseURL }) => {
		const form = {
			'x-sveltekit-action': 'true',
			accept: 'application/json',
			origin: baseURL!
		};
		const project = await request.post('/api/projects', { data: { name: `Toasts ${key}` } });
		expect(project.ok()).toBe(true);
		projectId = (await project.json()).data.id;
		// One draft per variant and per kind of toast, since a request for review changes the case.
		for (let i = 0; i < VARIANTS.length * 2; i++) {
			const response = await request.post(`/projects/${projectId}/test-cases/new`, {
				form: { title: `Toast case ${i} ${key}`, priority: 'MEDIUM' },
				headers: form
			});
			const location = ((await response.json()) as { location: string }).location;
			caseIds.push(Number(location.match(/test-cases\/(\d+)/)?.[1]));
		}
	});

	test.afterAll(async ({ request }) => {
		if (projectId) await request.delete(`/api/projects/${projectId}`);
	});

	async function setup(
		browser: import('@playwright/test').Browser,
		baseURL: string,
		variant: (typeof VARIANTS)[number]
	) {
		const context = await browser.newContext({
			baseURL,
			viewport: { width: variant.width, height: variant.height },
			colorScheme: variant.scheme,
			storageState: './e2e/.auth-storage.json'
		});
		await context.addCookies([{ name: 'PARAGLIDE_LOCALE', value: variant.locale, url: baseURL }]);
		return context;
	}

	async function inspect(page: Page, expectedText: string, label: string) {
		const toast = page.locator(TOAST).filter({ hasText: expectedText }).first();
		await expect(toast, `${label}: toast text`).toBeVisible();
		// Let the entrance animation finish; the box is not final before.
		await page.waitForTimeout(500);
		const box = (await toast.boundingBox())!;
		const view = page.viewportSize()!;
		expect(box.x, `${label}: left edge`).toBeGreaterThanOrEqual(-1);
		expect(box.y, `${label}: top edge`).toBeGreaterThanOrEqual(-1);
		expect(box.x + box.width, `${label}: right edge`).toBeLessThanOrEqual(view.width + 1);
		expect(box.y + box.height, `${label}: bottom edge`).toBeLessThanOrEqual(view.height + 1);

		const audit = await new AxeBuilder({ page })
			.include(TOAST)
			.withTags(['wcag2a', 'wcag2aa'])
			.analyze();
		expect(
			audit.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? '')),
			`${label}: axe`
		).toEqual([]);

		// Announced without moving focus: the toasts live in a polite live region.
		const live = await page
			.locator('[aria-live]')
			.filter({ has: page.locator(TOAST) })
			.count();
		expect(live, `${label}: toast inside an aria-live region`).toBeGreaterThan(0);
		return toast;
	}

	for (const [index, variant] of VARIANTS.entries())
		test(`${variant.name}: the success toast fits, is readable and goes away`, async ({
			browser,
			baseURL
		}) => {
			test.setTimeout(90_000);
			const text = TEXT[variant.locale];
			const context = await setup(browser, baseURL!, variant);
			try {
				const page = await context.newPage();
				await page.goto(`/projects/${projectId}/test-cases/${caseIds[index]}`);
				const button = page.getByRole('button', { name: text.submit });
				// A click before hydration finishes is ignored, so retry until the toast shows.
				await expect(async () => {
					await button.click({ timeout: 2000 });
					await expect(page.locator(TOAST).filter({ hasText: text.ok })).toBeVisible({
						timeout: 2500
					});
				}).toPass({ timeout: 20_000 });
				const toast = await inspect(page, text.ok, variant.name);
				await expect(toast, `${variant.name}: toast disappears by itself`).toBeHidden({
					timeout: 15_000
				});
			} finally {
				await context.close();
			}
		});

	for (const [index, variant] of VARIANTS.entries())
		test(`${variant.name}: the error toast appears when the request fails and the page stays usable`, async ({
			browser,
			baseURL
		}) => {
			test.setTimeout(90_000);
			const text = TEXT[variant.locale];
			const context = await setup(browser, baseURL!, variant);
			try {
				const page = await context.newPage();
				await page.route('**/approval', (route) =>
					route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' })
				);
				await page.goto(`/projects/${projectId}/test-cases/${caseIds[VARIANTS.length + index]}`);
				const button = page.getByRole('button', { name: text.submit });
				const error = page.locator(TOAST).filter({ hasNotText: text.ok });
				await expect(async () => {
					await button.click({ timeout: 2000 });
					await expect(error.first()).toBeVisible({ timeout: 2500 });
				}).toPass({ timeout: 20_000 });
				const shown = (await error.first().innerText()).trim();
				await inspect(page, shown.split('\n')[0], `${variant.name} (error)`);
				// The failed request must not leave the button disabled or the page broken.
				await expect(button).toBeEnabled();
			} finally {
				await context.close();
			}
		});

	// Several failures in a row stack their toasts. Collapsed they overlap by design, so what has
	// to hold is that the newest one is fully readable on top and every one stays on screen;
	// expanded (pointer over the stack) they must not cover each other.
	for (const [index, variant] of VARIANTS.entries())
		if (variant.name.includes('375px') || variant.name.includes('en light 200%'))
			test(`${variant.name}: toasts that pile up stay on screen, the newest one readable`, async ({
				browser,
				baseURL
			}) => {
				test.setTimeout(90_000);
				const text = TEXT[variant.locale];
				const context = await setup(browser, baseURL!, variant);
				try {
					const page = await context.newPage();
					await page.route('**/approval', (route) =>
						route.fulfill({
							status: 500,
							contentType: 'application/json',
							body: '{"error":"boom"}'
						})
					);
					await page.goto(`/projects/${projectId}/test-cases/${caseIds[VARIANTS.length + index]}`);
					const button = page.getByRole('button', { name: text.submit });
					const toasts = page.locator(TOAST);
					await expect(async () => {
						await button.click({ timeout: 2000 });
						await expect(toasts.first()).toBeVisible({ timeout: 2500 });
					}).toPass({ timeout: 20_000 });
					for (let click = 0; click < 4; click++) {
						await expect(button).toBeEnabled();
						await button.click();
					}
					await expect.poll(() => toasts.count(), { timeout: 5000 }).toBeGreaterThan(2);
					// The animation of the last arrival must finish before anything is measured.
					await page.waitForTimeout(700);

					const view = page.viewportSize()!;
					const boxes = async () => {
						const all = await toasts.all();
						const result: { x: number; y: number; width: number; height: number }[] = [];
						for (const toast of all) {
							if ((await toast.getAttribute('data-visible')) === 'false') continue;
							result.push((await toast.boundingBox())!);
						}
						return result;
					};
					const inside = (b: { x: number; y: number; width: number; height: number }) =>
						b.x >= -1 &&
						b.y >= -1 &&
						b.x + b.width <= view.width + 1 &&
						b.y + b.height <= view.height + 1;

					const stack = await boxes();
					expect(stack.length, `${variant.name}: some toasts are shown`).toBeGreaterThan(1);
					expect(
						stack.length,
						`${variant.name}: no more than the visible limit`
					).toBeLessThanOrEqual(3);
					for (const box of stack)
						expect(inside(box), `${variant.name}: ${JSON.stringify(box)}`).toBe(true);

					// The newest toast is on top: the point at its centre belongs to it.
					const front = page.locator(`${TOAST}[data-front="true"]`);
					await expect(front).toHaveCount(1);
					const frontBox = (await front.boundingBox())!;
					const onTop = await page.evaluate(
						([x, y]) =>
							document
								.elementFromPoint(x, y)
								?.closest('[data-sonner-toast]')
								?.getAttribute('data-front'),
						[frontBox.x + frontBox.width / 2, frontBox.y + frontBox.height / 2]
					);
					expect(onTop, `${variant.name}: the front toast is not covered`).toBe('true');

					// Pointer over the stack expands it: nothing overlaps then.
					await page.mouse.move(frontBox.x + frontBox.width / 2, frontBox.y + frontBox.height / 2);
					await expect(page.locator(`${TOAST}[data-front="true"]`)).toHaveAttribute(
						'data-expanded',
						'true',
						{ timeout: 3000 }
					);
					await page.waitForTimeout(500);
					const expanded = (await boxes()).sort((a, b) => a.y - b.y);
					for (const box of expanded)
						expect(inside(box), `${variant.name} expanded: ${JSON.stringify(box)}`).toBe(true);
					for (let i = 1; i < expanded.length; i++)
						expect(
							expanded[i].y,
							`${variant.name} expanded: toast ${i} starts below toast ${i - 1}`
						).toBeGreaterThanOrEqual(expanded[i - 1].y + expanded[i - 1].height - 1);

					const audit = await new AxeBuilder({ page })
						.include(TOAST)
						.withTags(['wcag2a', 'wcag2aa'])
						.analyze();
					expect(
						audit.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))
					).toEqual([]);
					await expect(button).toBeEnabled();
				} finally {
					await context.close();
				}
			});
});
