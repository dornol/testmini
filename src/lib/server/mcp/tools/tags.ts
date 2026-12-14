import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { db } from '#lib/server/db/index.ts';
import { testCase, tag, testCaseTag } from '#lib/server/db/schema.ts';
import { ok, err, requireProjectCreator, mcpPositiveIdSchema } from '../helpers';
import { eq, and, sql } from 'drizzle-orm';
import { createTagSchema, updateTagSchema } from '#lib/schemas/tag.schema.ts';

function firstValidationError(error: { issues: Array<{ message: string }> }): string {
	return error.issues[0]?.message ?? 'Invalid tag';
}

export function registerTagTools(server: McpServer, projectId: number) {
	server.tool('list-tags', 'List all tags for the project', {}, async () => {
		const tags = await db
			.select({ id: tag.id, name: tag.name, color: tag.color })
			.from(tag)
			.where(eq(tag.projectId, projectId));

		return ok(tags);
	});

	server.tool(
		'create-tag',
		'Create a new tag',
		{
			name: z.string().min(1).max(50).describe('Tag name'),
			color: z.string().optional().describe('Tag color hex (default: #6b7280)')
		},
		async ({ name, color }) => {
			const creator = await requireProjectCreator(projectId);
			if (typeof creator !== 'string') return creator;

			const parsed = createTagSchema.safeParse({
				name: name.trim(),
				color: color?.trim() ?? '#6b7280'
			});
			if (!parsed.success) return err(firstValidationError(parsed.error));

			const existing = await db.query.tag.findFirst({
				where: and(eq(tag.projectId, projectId), eq(tag.name, parsed.data.name))
			});
			if (existing) return err('Tag name already exists');

			const [created] = await db
				.insert(tag)
				.values({
					projectId,
					name: parsed.data.name,
					color: parsed.data.color,
					createdBy: creator
				})
				.returning();

			if (!created) return err('Failed to create tag');
			return ok(created);
		}
	);

	server.tool(
		'delete-tag',
		'Delete a tag by ID',
		{ tagId: mcpPositiveIdSchema.describe('Tag ID') },
		async ({ tagId }) => {
			const t = await db.query.tag.findFirst({
				where: and(eq(tag.id, tagId), eq(tag.projectId, projectId))
			});
			if (!t) return err('Tag not found');

			const deleted = await db.transaction(async (tx) => {
				await tx
					.delete(testCaseTag)
					.where(
						and(
							eq(testCaseTag.tagId, tagId),
							sql`exists (select 1 from tag where id = ${tagId} and project_id = ${projectId})`
						)
					);
				const [deletedTag] = await tx
					.delete(tag)
					.where(and(eq(tag.id, tagId), eq(tag.projectId, projectId)))
					.returning();
				return deletedTag;
			});
			if (!deleted) return err('Tag not found');

			return ok({ success: true, deletedId: tagId });
		}
	);

	server.tool(
		'add-tag-to-test-case',
		'Add a tag to a test case',
		{
			testCaseId: mcpPositiveIdSchema.describe('Test case ID'),
			tagId: mcpPositiveIdSchema.describe('Tag ID')
		},
		async ({ testCaseId, tagId }) => {
			const tc = await db.query.testCase.findFirst({
				where: and(eq(testCase.id, testCaseId), eq(testCase.projectId, projectId))
			});
			if (!tc) return err('Test case not found');

			const t = await db.query.tag.findFirst({
				where: and(eq(tag.id, tagId), eq(tag.projectId, projectId))
			});
			if (!t) return err('Tag not found');

			const [inserted] = await db
				.insert(testCaseTag)
				.values({ testCaseId, tagId })
				.onConflictDoNothing()
				.returning({ testCaseId: testCaseTag.testCaseId });

			return ok({ success: true, testCaseId, tagId, added: !!inserted });
		}
	);

	server.tool(
		'remove-tag-from-test-case',
		'Remove a tag from a test case',
		{
			testCaseId: mcpPositiveIdSchema.describe('Test case ID'),
			tagId: mcpPositiveIdSchema.describe('Tag ID')
		},
		async ({ testCaseId, tagId }) => {
			const tc = await db.query.testCase.findFirst({
				where: and(eq(testCase.id, testCaseId), eq(testCase.projectId, projectId))
			});
			if (!tc) return err('Test case not found');

			const t = await db.query.tag.findFirst({
				where: and(eq(tag.id, tagId), eq(tag.projectId, projectId))
			});
			if (!t) return err('Tag not found');

			const deleted = await db
				.delete(testCaseTag)
				.where(
					and(
						eq(testCaseTag.testCaseId, testCaseId),
						eq(testCaseTag.tagId, tagId),
						sql`exists (select 1 from tag where id = ${tagId} and project_id = ${projectId})`
					)
				)
				.returning({ testCaseId: testCaseTag.testCaseId });

			return ok({ success: true, testCaseId, tagId, removed: deleted.length > 0 });
		}
	);

	server.tool(
		'update-tag',
		'Update a tag name or color',
		{
			tagId: mcpPositiveIdSchema.describe('Tag ID'),
			name: z.string().min(1).max(50).optional().describe('New name'),
			color: z.string().optional().describe('New color hex')
		},
		async ({ tagId, name, color }) => {
			if (name === undefined && color === undefined) return err('No fields to update');

			const inputValidation = updateTagSchema.safeParse({
				tagId,
				name: name?.trim() ?? 'existing',
				color: color?.trim() ?? '#000000'
			});
			if (!inputValidation.success) return err(firstValidationError(inputValidation.error));

			const t = await db.query.tag.findFirst({
				where: and(eq(tag.id, tagId), eq(tag.projectId, projectId))
			});
			if (!t) return err('Tag not found');

			const parsed = updateTagSchema.safeParse({
				tagId,
				name: name === undefined ? t.name : inputValidation.data.name,
				color: color === undefined ? t.color : inputValidation.data.color
			});
			if (!parsed.success) return err(firstValidationError(parsed.error));

			if (parsed.data.name !== t.name) {
				const duplicate = await db.query.tag.findFirst({
					where: and(eq(tag.projectId, projectId), eq(tag.name, parsed.data.name))
				});
				if (duplicate && duplicate.id !== tagId) return err('Tag name already exists');
			}

			const updates: Record<string, unknown> = {};
			if (name !== undefined) updates.name = parsed.data.name;
			if (color !== undefined) updates.color = parsed.data.color;

			const [updated] = await db
				.update(tag)
				.set(updates)
				.where(and(eq(tag.id, tagId), eq(tag.projectId, projectId)))
				.returning();
			if (!updated) return err('Tag not found');
			return ok(updated);
		}
	);
}
