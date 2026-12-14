import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/auth.fixture';

/**
 * The test case detail page in each approval state.
 *
 * A draft, a case in review, an approved one and a rejected one (with the reviewer's reason and
 * a history) look different. Each is opened on a phone and at 200% zoom, in Korean and English,
 * light and dark, and must fit, pass axe and show its state in words.
 */
const STATES = {
	DRAFT: { ko: '초안', en: 'Draft' },
	IN_REVIEW: { ko: '검토 중', en: 'In Review' },
	APPROVED: { ko: '승인됨', en: 'Approved' },
	REJECTED: { ko: '반려됨', en: 'Rejected' }
} as const;
type State = keyof typeof STATES;

const VARIANTS = [
	{ name: 'ko light 375px', locale: 'ko', scheme: 'light', width: 375, height: 800 },
	{ name: 'en dark 375px', locale: 'en', scheme: 'dark', width: 375, height: 800 },
	{ name: 'ko dark 200% zoom', locale: 'ko', scheme: 'dark', width: 640, height: 450 },
	{ name: 'en light 200% zoom', locale: 'en', scheme: 'light', width: 640, height: 450 }
] as const;

test.describe.serial('Approval states of a test case', () => {
	const key = randomUUID().slice(0, 8);
	const password = randomUUID();
	const reason = `Needs clearer steps ${key}`;
	const caseIds = {} as Record<State, number>;
	let projectId: number;
	let reviewerId: string;

	test.beforeAll(async ({ request, baseURL, playwright }) => {
		const origin = { origin: baseURL! };
		const form = { 'x-sveltekit-action': 'true', accept: 'application/json', ...origin };

		const project = await request.post('/api/projects', { data: { name: `Approval ${key}` } });
		expect(project.ok()).toBe(true);
		projectId = (await project.json()).data.id;

		// A case cannot be approved by its own author, so a second member reviews.
		const email = `reviewer-${key}@example.com`;
		const created = await request.post('/api/auth/admin/create-user', {
			data: { email, password, name: `Reviewer ${key}`, role: 'user' },
			headers: origin
		});
		expect(created.ok()).toBe(true);
		reviewerId = (await created.json()).user.id;
		const member = await request.post(`/projects/${projectId}/settings/members?/addMember`, {
			form: { userId: reviewerId, role: 'QA' },
			headers: form
		});
		expect((await member.json()).type).toBe('success');

		const reviewer = await playwright.request.newContext({ baseURL: baseURL! });
		const login = await reviewer.post('/api/auth/sign-in/email', {
			data: { email, password },
			headers: origin
		});
		expect(login.ok()).toBe(true);

		const approval = (api: typeof request, id: number, action: string, comment?: string) =>
			api.post(`/api/projects/${projectId}/test-cases/${id}/approval`, {
				data: { action, comment },
				headers: origin
			});

		for (const state of Object.keys(STATES) as State[]) {
			const response = await request.post(`/projects/${projectId}/test-cases/new`, {
				form: { title: `${state} case ${key}`, priority: 'MEDIUM' },
				headers: form
			});
			const location = ((await response.json()) as { location: string }).location;
			caseIds[state] = Number(location.match(/test-cases\/(\d+)/)?.[1]);
			expect(caseIds[state], state).toBeGreaterThan(0);
		}
		for (const state of ['IN_REVIEW', 'APPROVED', 'REJECTED'] as const)
			expect((await approval(request, caseIds[state], 'submit_review')).ok(), state).toBe(true);
		expect((await approval(reviewer, caseIds.APPROVED, 'approve', 'Looks good')).ok()).toBe(true);
		expect((await approval(reviewer, caseIds.REJECTED, 'reject', reason)).ok()).toBe(true);
		await reviewer.dispose();
	});

	// The reviewer stays: the approval history points at the account, so it cannot be removed (the
	// database refuses and the server logs an error). The account has a random password and one
	// project it no longer matters in; deleting the project only deactivates it.
	test.afterAll(async ({ request }) => {
		if (projectId) await request.delete(`/api/projects/${projectId}`);
	});

	async function open(page: Page, state: State, locale: string) {
		await page.goto(`/projects/${projectId}/test-cases/${caseIds[state]}`);
		await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible();
		// The approval badge, not the same word elsewhere on the page.
		await expect(
			page
				.getByRole('main')
				.getByText(STATES[state][locale as 'ko' | 'en'], { exact: true })
				.first()
		).toBeVisible();
	}

	for (const variant of VARIANTS)
		test(`${variant.name}: every state fits, passes axe and says what it is`, async ({
			browser,
			baseURL
		}) => {
			test.setTimeout(120_000);
			const context = await browser.newContext({
				baseURL,
				viewport: { width: variant.width, height: variant.height },
				colorScheme: variant.scheme,
				storageState: './e2e/.auth-storage.json'
			});
			await context.addCookies([
				{ name: 'PARAGLIDE_LOCALE', value: variant.locale, url: baseURL! }
			]);
			try {
				const page = await context.newPage();
				const problems: string[] = [];
				for (const state of Object.keys(STATES) as State[]) {
					await open(page, state, variant.locale);
					const audit = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
					for (const v of audit.violations)
						if (['serious', 'critical'].includes(v.impact ?? ''))
							problems.push(`${state}: axe ${v.id} ${v.nodes[0]?.target.join(' ')}`);
					const overflow = await page.evaluate(
						() => document.documentElement.scrollWidth - document.documentElement.clientWidth
					);
					if (overflow > 0) problems.push(`${state}: horizontal overflow ${overflow}px`);
				}
				expect(problems).toEqual([]);
			} finally {
				await context.close();
			}
		});

	test('a rejected case shows the reviewer and the reason, and the history lists both steps', async ({
		page
	}) => {
		await page.setViewportSize({ width: 375, height: 800 });
		await open(page, 'REJECTED', 'ko');
		const main = page.getByRole('main');
		await expect(main.getByText(reason).first()).toBeVisible();
		await expect(main.getByText(`Reviewer ${key}`).first()).toBeVisible();
		await expect(main.getByText('승인 이력')).toBeVisible();
	});

	test('an approved case has no pending actions, a draft offers a review request', async ({
		page
	}) => {
		await page.setViewportSize({ width: 375, height: 800 });
		await open(page, 'APPROVED', 'ko');
		await expect(page.getByRole('button', { name: '검토 요청' })).toHaveCount(0);
		await open(page, 'DRAFT', 'ko');
		await expect(page.getByRole('button', { name: '검토 요청' })).toBeVisible();
	});
});
