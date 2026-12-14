import { describe, expect, it } from 'vitest';
import * as m from '#lib/paraglide/messages.js';

/**
 * English count messages must use the singular for exactly one. Each row is a message, the plural
 * noun it uses and the singular noun it should use for 1. Add a row when a message gets a count.
 */
const messages = {
	common_total_count: ['items', 'item'],
	projects_result_count: ['projects', 'project'],
	projects_members_count: ['members', 'member'],
	reports_runs_count: ['runs', 'run'],
	shared_runs: ['runs', 'run'],
	admin_users_total: ['users', 'user'],
	admin_projects_total: ['projects', 'project'],
	audit_logs_total: ['entries', 'entry'],
	my_work_result_count: ['work items', 'work item'],
	tc_bulk_success: ['test cases', 'test case'],
	tc_bulk_deleted: ['test cases', 'test case'],
	tc_bulk_cloned: ['test cases', 'test case'],
	tc_bulk_delete_confirm: ['test cases', 'test case'],
	tc_import_success: ['test cases', 'test case'],
	suite_tc_count: ['test cases', 'test case'],
	retest_run_created: ['test cases', 'test case'],
	run_showing_count: ['executions', 'execution'],
	bulk_pass_success: ['items', 'item'],
	bulk_status_success: ['items', 'item'],
	tp_items_count: ['cases', 'case'],
	ui_suite_loaded: ['cases', 'case']
} as const;

type CountMessage = (inputs: { count: number }, options: { locale: 'en' | 'ko' }) => string;

describe('English count messages', () => {
	for (const [key, [plural, singular]] of Object.entries(messages)) {
		const message = (m as unknown as Record<string, CountMessage>)[key];

		it(`${key}: 1 ${singular}, 0 and 2 ${plural}`, () => {
			expect(message({ count: 1 }, { locale: 'en' })).toContain(`1 ${singular}`);
			expect(message({ count: 1 }, { locale: 'en' })).not.toContain(`1 ${plural}`);
			for (const count of [0, 2, 12])
				expect(message({ count }, { locale: 'en' })).toContain(`${count} ${plural}`);
		});
	}
});
