import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/auth.fixture';

/**
 * Keyboard use beyond walking forward with Tab: walking back with Shift+Tab, the arrow keys inside
 * widgets (tabs, menus), and leaving a widget with Escape. Each of these has its own rules, and a
 * widget swapped for another library or restyled breaks them without any other test noticing.
 */
const STOPS = 10;

/** What has focus, in words that stay the same between two visits. */
async function focused(page: Page) {
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		if (!el || el === document.body) return 'body';
		const name =
			el.getAttribute('aria-label') ||
			el.innerText?.trim().slice(0, 30) ||
			el.getAttribute('href') ||
			el.id ||
			'';
		return `${el.tagName.toLowerCase()}|${el.getAttribute('role') ?? ''}|${name}`;
	});
}

/**
 * Tab forward through the page (or to its end, if it has fewer stops), then Shift+Tab back: the way
 * back is the way forward reversed.
 */
async function walkBackAndForth(page: Page, label: string) {
	const forward: string[] = [];
	for (let i = 0; i < STOPS; i++) {
		await page.keyboard.press('Tab');
		const now = await focused(page);
		if (now === 'body') {
			// Past the last stop: the browser's own controls come next. One Shift+Tab is back on it.
			await page.keyboard.press('Shift+Tab');
			expect(await focused(page), `${label}: Shift+Tab from the end lands on the last stop`).toBe(
				forward.at(-1)
			);
			break;
		}
		forward.push(now);
	}
	expect(forward.length, `${label}: Tab reaches several controls`).toBeGreaterThanOrEqual(3);
	expect(new Set(forward).size, `${label}: focus moves on at every Tab`).toBe(forward.length);

	const back: string[] = [];
	for (let i = 0; i < forward.length - 1; i++) {
		await page.keyboard.press('Shift+Tab');
		back.push(await focused(page));
	}
	expect(back, `${label}: Shift+Tab retraces the Tab order`).toEqual(
		forward.slice(0, -1).reverse()
	);
}

test.describe.serial('Keyboard: widgets and the way back', () => {
	const key = randomUUID().slice(0, 8);
	let projectId: number;

	test.beforeAll(async ({ request }) => {
		const project = await request.post('/api/projects', { data: { name: `Keyboard ${key}` } });
		expect(project.ok()).toBe(true);
		projectId = (await project.json()).data.id;
	});

	test.afterAll(async ({ request }) => {
		if (projectId) await request.delete(`/api/projects/${projectId}`);
	});

	for (const [name, path] of [
		['projects', () => '/projects'],
		['project dashboard', () => `/projects/${projectId}`],
		['test case list', () => `/projects/${projectId}/test-cases`],
		['new test case form', () => `/projects/${projectId}/test-cases/new`],
		['admin users', () => '/admin/users']
	] as const)
		test(`${name}: Shift+Tab retraces the Tab order`, async ({ page }) => {
			await page.goto(path());
			await page.waitForLoadState('networkidle');
			await walkBackAndForth(page, name);
		});

	test('the login page, too, for a visitor who is not signed in', async ({ browser, baseURL }) => {
		const context = await browser.newContext({ baseURL, storageState: undefined });
		const page = await context.newPage();
		await page.goto('/auth/login');
		await page.waitForLoadState('networkidle');
		await walkBackAndForth(page, 'login');
		await context.close();
	});

	test('tabs: arrow keys, Home and End move between the tabs and select them', async ({ page }) => {
		await page.goto(`/projects/${projectId}/test-cases/new`);
		await page.waitForLoadState('networkidle');
		const tabs = page.getByRole('tab');
		await expect(tabs).toHaveCount(2);
		const [first, second] = [tabs.nth(0), tabs.nth(1)];

		await first.focus();
		await expect(first).toHaveAttribute('aria-selected', 'true');
		await page.keyboard.press('ArrowRight');
		await expect(second).toBeFocused();
		await expect(second).toHaveAttribute('aria-selected', 'true');
		await page.keyboard.press('ArrowRight');
		await expect(first, 'the last tab wraps to the first').toBeFocused();
		await page.keyboard.press('End');
		await expect(second).toBeFocused();
		await page.keyboard.press('Home');
		await expect(first).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(second, 'the first tab wraps to the last').toBeFocused();
		// One tab stop for the whole list: Tab leaves it instead of walking through the other tab.
		await page.keyboard.press('Tab');
		await expect(tabs.filter({ has: page.locator(':focus') })).toHaveCount(0);
	});

	test('menu: Enter opens, arrows move through the items, Escape closes and returns focus', async ({
		page
	}) => {
		await page.goto('/projects');
		await page.waitForLoadState('networkidle');
		const trigger = page.getByRole('button', { name: '언어 변경' });
		await trigger.focus();
		await expect(async () => {
			await page.keyboard.press('Enter');
			await expect(page.getByRole('menu')).toBeVisible({ timeout: 1500 });
		}).toPass({ timeout: 15_000 });

		const items = page.getByRole('menuitem');
		await expect(items).toHaveCount(2);
		// The menu puts focus inside itself; the arrows walk the items and stop at the ends.
		await page.keyboard.press('ArrowDown');
		const firstFocus = await focused(page);
		await page.keyboard.press('ArrowDown');
		const secondFocus = await focused(page);
		expect(secondFocus, 'ArrowDown moves to the next item').not.toBe(firstFocus);
		await page.keyboard.press('ArrowUp');
		expect(await focused(page), 'ArrowUp moves back').toBe(firstFocus);

		await page.keyboard.press('Escape');
		await expect(page.getByRole('menu')).toBeHidden();
		await expect(trigger, 'focus returns to the button that opened the menu').toBeFocused();
	});
});

/**
 * Reordering by keyboard: the drag handle picks a case up with Enter, the arrows move it, and Enter
 * or Escape drops it where it is (the drag library treats Escape as a drop, not a cancel). The new
 * order has to be saved, not only drawn.
 */
test.describe.serial('Keyboard: reordering test cases', () => {
	const key = randomUUID().slice(0, 8);
	let projectId: number;

	test.beforeAll(async ({ request, baseURL }) => {
		const project = await request.post('/api/projects', { data: { name: `Keyboard dnd ${key}` } });
		expect(project.ok()).toBe(true);
		projectId = (await project.json()).data.id;
		for (const letter of ['A', 'B', 'C'])
			await request.post(`/projects/${projectId}/test-cases/new`, {
				form: { title: `Case ${letter} ${key}`, priority: 'MEDIUM' },
				headers: { 'x-sveltekit-action': 'true', accept: 'application/json', origin: baseURL! }
			});
	});

	test.afterAll(async ({ request }) => {
		if (projectId) await request.delete(`/api/projects/${projectId}`);
	});

	const order = async (page: Page) =>
		(await page.getByText(new RegExp(`^Case [ABC] ${key}$`)).allInnerTexts()).map(
			(text) => text.trim()[5]
		);
	async function open(page: Page) {
		await page.goto(`/projects/${projectId}/test-cases`);
		await expect(page.getByText(`Case A ${key}`)).toBeVisible();
		await expect(page.getByRole('button', { name: '드래그하여 순서 변경' })).toHaveCount(3);
	}
	const firstHandle = (page: Page) =>
		page.getByRole('button', { name: '드래그하여 순서 변경' }).first();

	test('Enter drops it where it is, and the order is saved', async ({ page }) => {
		await open(page);
		await firstHandle(page).focus();
		await page.keyboard.press('Enter');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		await expect.poll(() => order(page)).toEqual(['B', 'A', 'C']);

		await page.reload();
		await open(page);
		expect(await order(page), 'the new order survives a reload').toEqual(['B', 'A', 'C']);
	});

	test('Escape ends the drag where the case is (it does not cancel), and that is saved', async ({
		page
	}) => {
		// Runs after the test above, so the order starts as B, A, C.
		await open(page);
		expect(await order(page)).toEqual(['B', 'A', 'C']);
		await firstHandle(page).focus();
		await page.keyboard.press('Enter');
		await page.keyboard.press('ArrowDown');
		await expect
			.poll(() => order(page), { message: 'the case moves while held' })
			.toEqual(['A', 'B', 'C']);
		// A screen reader is told what is happening.
		await expect(page.locator('#dnd-action-aria-alert')).not.toBeEmpty();
		await page.keyboard.press('Escape');
		await expect
			.poll(() => order(page), { message: 'the case stays where it was moved' })
			.toEqual(['A', 'B', 'C']);
		await page.reload();
		await open(page);
		expect(await order(page), 'the order was saved').toEqual(['A', 'B', 'C']);
	});
});
