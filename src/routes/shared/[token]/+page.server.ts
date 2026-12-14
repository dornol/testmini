import type { PageServerLoad } from './$types';
import { error } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.ts';
import { sharedReport, project } from '#lib/server/db/schema.ts';
import { eq } from 'drizzle-orm';
import { parseDateRange, loadReportData } from '#lib/server/report-data.ts';
import { reportCalendarDate } from '#lib/report-calendar.ts';

const SHARE_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export const load: PageServerLoad = async ({ params }) => {
	if (!SHARE_TOKEN_PATTERN.test(params.token)) {
		error(404, 'Report not found');
	}

	const report = await db.query.sharedReport.findFirst({
		where: eq(sharedReport.token, params.token)
	});

	if (!report) error(404, 'Report not found');
	if (report.expiresAt && report.expiresAt < new Date()) error(410, 'Report link has expired');

	const proj = await db.query.project.findFirst({
		where: eq(project.id, report.projectId)
	});

	if (!proj || !proj.active) error(404, 'Report not found');

	const config = report.config as { from?: string; to?: string; preset?: string };
	const range = parseDateRange(config);
	const { envStats, recentRuns, priorityStats, dailyResults, topFailingCases } =
		await loadReportData(report.projectId, range);

	return {
		reportName: report.name,
		projectName: proj.name,
		envStats,
		recentRuns,
		priorityStats,
		dailyResults,
		topFailingCases,
		dateRange: {
			from: range.from ? reportCalendarDate(range.from) : null,
			to: range.to ? reportCalendarDate(range.to) : null,
			allTime: range.allTime
		}
	};
};
