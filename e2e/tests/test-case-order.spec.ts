import { randomUUID } from 'node:crypto';
import { test, expect } from '../fixtures/auth.fixture';

/**
 * New cases all start with the same sort order, so the list has to break the tie itself. Without
 * a tiebreak the database returns them in the order the rows happen to sit on disk, which changes
 * once a case is edited: the case moved to the end of the list for no reason a user could see.
 */
test('cases that were never reordered stay in the order they were created, even after an edit', async ({
	page,
	request,
	baseURL
}) => {
	const key = randomUUID().slice(0, 8);
	const project = await request.post('/api/projects', { data: { name: `Case order ${key}` } });
	const projectId = (await project.json()).data.id;
	try {
		const ids: string[] = [];
		for (const letter of ['A', 'B', 'C', 'D']) {
			const created = await request.post(`/projects/${projectId}/test-cases/new`, {
				form: { title: `Case ${letter} ${key}`, priority: 'MEDIUM' },
				headers: { 'x-sveltekit-action': 'true', accept: 'application/json', origin: baseURL! }
			});
			const body = await created.json();
			ids.push(String(body.location).match(/test-cases\/(\d+)$/)?.[1] ?? '');
		}
		expect(ids.every(Boolean), 'the new cases came back with their ids').toBe(true);

		const listed = async () => {
			await page.goto(`/projects/${projectId}/test-cases`);
			await expect(page.getByText(`Case A ${key}`)).toBeVisible();
			return (await page.getByText(new RegExp(`^Case [A-D] ${key}$`)).allInnerTexts()).map(
				(text) => text.trim()[5]
			);
		};
		expect(await listed()).toEqual(['A', 'B', 'C', 'D']);

		// Editing the first two writes new rows; the list must not follow them to the end.
		const firstTwo = ids.slice(0, 2);
		for (const id of firstTwo) {
			const edited = await request.patch(`/api/projects/${projectId}/test-cases/${id}`, {
				data: { priority: 'HIGH' }
			});
			expect(edited.ok()).toBe(true);
		}
		expect(await listed()).toEqual(['A', 'B', 'C', 'D']);
	} finally {
		await request.delete(`/api/projects/${projectId}`);
	}
});
