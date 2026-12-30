import { randomUUID } from 'node:crypto';
import { test, expect } from '../fixtures/auth.fixture';

/**
 * Where focus is when an alert dialog has just opened.
 *
 * bits-ui used to move focus into the dialog one animation frame after it appeared. A key pressed
 * on a button in that frame went to the first button instead, so a confirmation sometimes did
 * nothing (an Enter on "제거" that did not remove anyone). The dialog now moves focus when it
 * opens. This reads the focus in the first frame, before the library's own move could have run.
 */
test('focus is inside an alert dialog by its first frame, on its first button', async ({
	page,
	request,
	baseURL
}) => {
	const key = randomUUID().slice(0, 8);
	const name = `Dialog focus ${key}`;
	const headers = { origin: baseURL!, accept: 'application/json', 'x-sveltekit-action': 'true' };
	const created = await request.post('/admin/oidc-providers/new?/create', {
		form: {
			name,
			slug: `df-${key}`,
			providerType: 'OIDC',
			clientId: 'c',
			clientSecret: 's',
			authorizationUrl: 'https://1.1.1.1/authorize',
			tokenUrl: 'https://1.1.1.1/token'
		},
		headers
	});
	expect((await created.json()).type).toBe('redirect');

	try {
		await page.goto('/admin/oidc-providers');
		await page.waitForLoadState('networkidle');
		const trigger = page.getByRole('button', { name: `${name} 삭제` });
		const dialog = page.getByRole('alertdialog');

		for (let i = 0; i < 5; i++) {
			// A frame callback queued before the click runs ahead of the library's, in the same frame.
			const seen = await trigger.evaluate(
				(button) =>
					new Promise<{ inside: boolean; label: string }>((resolve) => {
						requestAnimationFrame(() => {
							const active = document.activeElement as HTMLElement | null;
							resolve({
								inside: !!active?.closest('[role=alertdialog]'),
								label: active?.textContent?.trim() ?? ''
							});
						});
						(button as HTMLElement).click();
					})
			);
			expect(seen.inside, `round ${i + 1}: focus is in the dialog in the first frame`).toBe(true);
			expect(seen.label, 'on its first button, the safe one').toBe('취소');
			await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused();
			await page.keyboard.press('Escape');
			await expect(dialog).toBeHidden();
		}
	} finally {
		const list = await (await request.get('/admin/oidc-providers')).text();
		const id = list
			.split(name)[0]
			.match(/\/admin\/oidc-providers\/(\d+)(?!.*\/admin\/oidc-providers\/\d+)/s)?.[1];
		if (id)
			await request.post('/admin/oidc-providers?/deleteProvider', {
				form: { providerId: id },
				headers
			});
	}
});
