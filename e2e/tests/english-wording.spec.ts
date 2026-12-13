import { randomUUID } from 'node:crypto';
import { test, expect } from '../fixtures/auth.fixture';

/**
 * English wording that depends on the count or the state of a screen. The messages are unit
 * tested; this checks that a production build still picks the right variant on a real page.
 */
test.describe.serial('English wording', () => {
	const key = randomUUID().slice(0, 8);
	let projectId: number;

	test.beforeAll(async ({ request }) => {
		const created = await request.post('/api/projects', { data: { name: `English ${key}` } });
		expect(created.ok()).toBe(true);
		projectId = (await created.json()).data.id;
	});

	test.afterAll(async ({ request }) => {
		if (projectId) await request.delete(`/api/projects/${projectId}`);
	});

	test.beforeEach(async ({ context, baseURL }) => {
		await context.addCookies([{ name: 'PARAGLIDE_LOCALE', value: 'en', url: baseURL! }]);
	});

	test('one member and one project use the singular', async ({ page }) => {
		await page.goto(`/projects?search=${encodeURIComponent(`English ${key}`)}`);
		const main = page.getByRole('main');
		await expect(main.getByText(`English ${key}`)).toBeVisible();
		await expect(main.getByText('1 member', { exact: true })).toBeVisible();
		await expect(main.getByText('1 project', { exact: true })).toBeVisible();
		await expect(main.getByText(/\b1 (members|projects)\b/)).toHaveCount(0);
	});

	test('a test case without steps says so, instead of "No results found."', async ({ page }) => {
		await page.goto(`/projects/${projectId}/test-cases/new`);
		await expect(page.getByText('No steps yet. Add a step.')).toBeVisible();
		await expect(page.getByText('No results found.')).toHaveCount(0);
	});
});
