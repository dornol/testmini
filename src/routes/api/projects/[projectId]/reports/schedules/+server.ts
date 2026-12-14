import { error } from '@sveltejs/kit';
import { withProjectRole } from '#lib/server/api-handler.ts';
import { db } from '#lib/server/db/index.ts';
import { reportSchedule } from '#lib/server/db/schema.ts';
import { eq } from 'drizzle-orm';
import { registerJob } from '#lib/server/report-scheduler.ts';
import { parseJsonBody } from '#lib/server/auth-utils.ts';
import { validateRequestBody } from '#lib/server/id-list-validation.ts';
import {
	REPORT_SCHEDULE_FIELDS,
	validateOptionalScheduleEnabled,
	validateReportScheduleFields,
	validateScheduleCronExpression,
	validateScheduleName,
	validateScheduleRecipientEmails,
	validateScheduleReportRange
} from '#lib/server/report-schedule-validation.ts';

export const GET = withProjectRole(['PROJECT_ADMIN'], async ({ projectId }) => {
	const schedules = await db
		.select()
		.from(reportSchedule)
		.where(eq(reportSchedule.projectId, projectId))
		.orderBy(reportSchedule.createdAt);

	return Response.json(schedules);
});

export const POST = withProjectRole(['PROJECT_ADMIN'], async ({ request, projectId, user }) => {
	const raw = validateRequestBody(await parseJsonBody(request));
	if (raw instanceof Response) return raw;
	validateReportScheduleFields(raw, REPORT_SCHEDULE_FIELDS);

	const safeName = validateScheduleName(raw.name);
	const safeCronExpression = validateScheduleCronExpression(raw.cronExpression);
	const safeRecipientEmails = validateScheduleRecipientEmails(raw.recipientEmails);
	const safeReportRange = validateScheduleReportRange(raw.reportRange);
	const safeEnabled = validateOptionalScheduleEnabled(raw.enabled);

	const [schedule] = await db
		.insert(reportSchedule)
		.values({
			projectId,
			name: safeName,
			cronExpression: safeCronExpression,
			recipientEmails: safeRecipientEmails,
			reportRange: safeReportRange,
			enabled: safeEnabled ?? true,
			createdBy: user.id
		})
		.returning();

	if (!schedule) {
		error(500, 'Failed to create report schedule');
	}

	if (schedule.enabled) {
		registerJob(schedule);
	}

	return Response.json(schedule, { status: 201 });
});
