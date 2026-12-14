<script lang="ts">
	import TouchCheckbox from '#lib/components/TouchCheckbox.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import PriorityBadge from '#lib/components/PriorityBadge.svelte';
	import AttachmentManager from '#lib/components/AttachmentManager.svelte';
	import CommentSection from '#lib/components/CommentSection.svelte';
	import { toast } from 'svelte-sonner';
	import { CircleAlert } from 'lucide-svelte';
	import { apiPost, apiDelete } from '#lib/api-client.ts';
	import { formatDurationFromDates } from '#lib/format-utils.ts';
	import { statusColorBg, executionStatusLabel } from '#lib/execution-status.ts';

	interface IssueLinkRecord {
		id: number;
		externalUrl: string;
		issueKey: string | null;
		title: string | null;
		status: string | null;
	}

	interface FailureRecord {
		id: number;
		testExecutionId: number;
		failureEnvironment: string | null;
		testMethod: string | null;
		errorMessage: string | null;
		stackTrace: string | null;
		comment: string | null;
		createdBy: string | null;
		createdAt: Date;
	}

	interface Execution {
		id: number;
		status: string;
		testCaseKey: string;
		testCaseTitle: string;
		testCasePriority: string;
		versionNo: number;
		executedBy: string | null;
		startedAt: string | Date | null;
		completedAt: string | Date | null;
	}

	interface Props {
		exec: Execution;
		failures: FailureRecord[];
		execIssueLinks?: IssueLinkRecord[];
		hasIssueTracker?: boolean;
		testCaseId?: number;
		canExecute: boolean;
		showCheckbox: boolean;
		isSelected: boolean;
		isUpdating?: boolean;
		priorityColor: string;
		viewFailuresExecId: number | null;
		commentOpenExecId: number | null;
		projectId: number;
		runId: number;
		currentUserId: string;
		userRole: string;
		onToggleSelect: (id: number) => void;
		onToggleStatusDropdown: (exec: Execution, event: MouseEvent) => void;
		onToggleViewFailures: (execId: number) => void;
		onToggleComments: (execId: number) => void;
		onOpenFailDialog: (execId: number, key: string) => void;
		onOpenEditFailure: (f: FailureRecord) => void;
		onOpenDeleteFailure: (id: number) => void;
		measureHeight: (node: HTMLElement, params: { execId: number }) => { destroy(): void };
	}

	let {
		exec,
		failures,
		execIssueLinks = [],
		hasIssueTracker = false,
		testCaseId,
		canExecute,
		showCheckbox,
		isSelected,
		isUpdating = false,
		priorityColor,
		viewFailuresExecId,
		commentOpenExecId,
		projectId,
		runId,
		currentUserId,
		userRole,
		onToggleSelect,
		onToggleStatusDropdown,
		onToggleViewFailures,
		onToggleComments,
		onOpenFailDialog,
		onOpenEditFailure,
		onOpenDeleteFailure,
		measureHeight
	}: Props = $props();

	let issueLinks = $state<IssueLinkRecord[]>([]);
	let showIssueLinkForm = $state(false);

	// Sync from prop (reactive)
	$effect(() => {
		issueLinks = execIssueLinks;
	});
	let newIssueLinkUrl = $state('');
	let linkingIssue = $state(false);

	async function handleLinkIssue() {
		if (linkingIssue || !newIssueLinkUrl.trim() || !testCaseId) return;
		linkingIssue = true;
		try {
			const created = await apiPost<IssueLinkRecord>(
				`/api/projects/${projectId}/test-cases/${testCaseId}/issue-links`,
				{ externalUrl: newIssueLinkUrl.trim(), executionId: exec.id }
			);
			issueLinks = [created, ...issueLinks];
			newIssueLinkUrl = '';
			showIssueLinkForm = false;
			toast.success(m.issue_link_linked());
		} catch {
			// handled
		} finally {
			linkingIssue = false;
		}
	}

	async function handleRemoveExecIssueLink(id: number) {
		if (!testCaseId) return;
		try {
			await apiDelete(`/api/projects/${projectId}/test-cases/${testCaseId}/issue-links/${id}`);
			issueLinks = issueLinks.filter((l) => l.id !== id);
			toast.success(m.issue_link_removed());
		} catch {
			// handled
		}
	}

	const showFailureDetails = $derived(exec.status === 'FAIL' && viewFailuresExecId === exec.id);
	const showComments = $derived(commentOpenExecId === exec.id);

	const commentUrl = $derived(
		`/api/projects/${projectId}/test-runs/${runId}/executions/${exec.id}/comments`
	);
</script>

<tr class="hover:bg-muted/50 border-b transition-colors">
	{#if showCheckbox}
		<td class="bg-clip-padding p-2 align-middle whitespace-nowrap">
			{#if exec.status === 'PENDING'}
				<TouchCheckbox
					dense
					checked={isSelected}
					onchange={() => onToggleSelect(exec.id)}
					aria-label={m.aria_select_item({ item: exec.testCaseKey })}
				/>
			{/if}
		</td>
	{/if}
	<td class="min-w-0 bg-clip-padding p-2 align-middle font-mono text-sm">
		<div class="space-y-1.5">
			<div class="flex items-center justify-between gap-2">
				<span class="shrink-0">{exec.testCaseKey}</span>
				<div class="flex shrink-0 items-center gap-1 sm:hidden">
					<PriorityBadge name={exec.testCasePriority} color={priorityColor} />
					{#if canExecute}
						<button
							type="button"
							data-status-dropdown
							class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium cursor-pointer hover:ring-1 hover:ring-ring/30 transition-all {statusColorBg(
								exec.status
							)}"
							class:underline={exec.status === 'FAIL' && failures.length > 0}
							class:opacity-50={isUpdating}
							disabled={isUpdating}
							onclick={(e) => onToggleStatusDropdown(exec, e)}
						>
							{executionStatusLabel(exec.status)}
							{#if exec.status === 'FAIL' && failures.length > 0}
								({failures.length})
							{/if}
						</button>
					{:else}
						<span
							class="inline-flex rounded-full px-2 py-0.5 text-xs font-medium {statusColorBg(
								exec.status
							)}"
						>
							{executionStatusLabel(exec.status)}
						</span>
					{/if}
				</div>
			</div>
			<div class="space-y-1 sm:hidden">
				<p class="break-words font-sans text-sm leading-snug font-medium">
					{exec.testCaseTitle}
					<span class="text-muted-foreground text-xs">(v{exec.versionNo})</span>
				</p>
				<div
					class="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 font-sans text-xs"
				>
					<span>{exec.executedBy ?? '-'}</span>
					<span>{formatDurationFromDates(exec.startedAt, exec.completedAt) ?? '-'}</span>
					{#if exec.status === 'FAIL' && failures.length > 0}
						<button
							type="button"
							class="inline-flex min-h-8 items-center gap-1 rounded text-muted-foreground hover:text-foreground"
							class:text-primary={showFailureDetails}
							onclick={() => onToggleViewFailures(exec.id)}
						>
							{m.fail_details()}
						</button>
					{/if}
					<button
						type="button"
						class="inline-flex min-h-8 items-center gap-1 rounded text-muted-foreground hover:text-foreground"
						class:text-primary={showComments}
						onclick={() => onToggleComments(exec.id)}
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
						</svg>
						{m.comment_title()}
					</button>
				</div>
			</div>
		</div>
	</td>
	<td class="hidden min-w-0 bg-clip-padding p-2 align-middle font-medium sm:table-cell">
		<span class="block truncate">
			{exec.testCaseTitle}
			<span class="text-muted-foreground text-xs"> (v{exec.versionNo})</span>
		</span>
	</td>
	<td class="hidden bg-clip-padding p-2 align-middle whitespace-nowrap sm:table-cell">
		<PriorityBadge name={exec.testCasePriority} color={priorityColor} />
	</td>
	<td class="hidden bg-clip-padding p-2 align-middle whitespace-nowrap sm:table-cell">
		{#if canExecute}
			<button
				type="button"
				data-status-dropdown
				class="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium cursor-pointer hover:ring-1 hover:ring-ring/30 transition-all {statusColorBg(
					exec.status
				)}"
				class:underline={exec.status === 'FAIL' && failures.length > 0}
				class:opacity-50={isUpdating}
				disabled={isUpdating}
				onclick={(e) => onToggleStatusDropdown(exec, e)}
			>
				{#if isUpdating}
					<svg
						class="h-3 w-3 animate-spin"
						xmlns="http://www.w3.org/2000/svg"
						fill="none"
						viewBox="0 0 24 24"
						><circle
							class="opacity-25"
							cx="12"
							cy="12"
							r="10"
							stroke="currentColor"
							stroke-width="4"
						></circle><path
							class="opacity-75"
							fill="currentColor"
							d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
						></path></svg
					>
				{/if}
				{executionStatusLabel(exec.status)}
				{#if exec.status === 'FAIL' && failures.length > 0}
					({failures.length})
				{/if}
			</button>
		{:else}
			<button
				type="button"
				class="inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium {statusColorBg(
					exec.status
				)}"
				onclick={() => {
					if (exec.status === 'FAIL') {
						onToggleViewFailures(exec.id);
					}
				}}
				class:cursor-pointer={exec.status === 'FAIL'}
				class:underline={exec.status === 'FAIL' && failures.length > 0}
			>
				{executionStatusLabel(exec.status)}
				{#if exec.status === 'FAIL' && failures.length > 0}
					({failures.length})
				{/if}
			</button>
		{/if}
	</td>
	<td
		class="text-muted-foreground hidden min-w-0 bg-clip-padding p-2 align-middle text-sm sm:table-cell"
	>
		<div class="truncate" title={exec.executedBy ?? '-'}>
			{exec.executedBy ?? '-'}
		</div>
	</td>
	<td
		class="text-muted-foreground hidden bg-clip-padding p-2 align-middle whitespace-nowrap text-xs tabular-nums sm:table-cell"
	>
		{formatDurationFromDates(exec.startedAt, exec.completedAt) ?? '-'}
	</td>
	<td class="hidden bg-clip-padding p-1 align-middle whitespace-nowrap sm:table-cell">
		<div class="flex items-center gap-1">
			{#if exec.status === 'FAIL' && failures.length > 0}
				<button
					type="button"
					class="inline-flex items-center justify-center rounded p-1 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
					class:text-primary={showFailureDetails}
					title={m.fail_details()}
					aria-label={m.fail_details()}
					onclick={() => onToggleViewFailures(exec.id)}
				>
					<CircleAlert class="size-4" aria-hidden="true" />
				</button>
			{/if}
			<button
				type="button"
				class="inline-flex items-center justify-center rounded p-1 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
				class:text-primary={showComments}
				title={m.exec_comment_title()}
				aria-label={m.exec_comment_title()}
				onclick={() => onToggleComments(exec.id)}
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
				</svg>
			</button>
		</div>
	</td>
</tr>

<!-- Inline failure details -->
{#if showFailureDetails}
	<tr>
		<td colspan="99">
			<div
				use:measureHeight={{ execId: exec.id }}
				class="bg-red-50 dark:bg-red-950/30 space-y-3 rounded-md p-4"
			>
				<div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
					<h4 class="text-sm font-medium text-red-800 dark:text-red-300">
						{m.fail_details()}
					</h4>
					{#if canExecute}
						<Button
							type="button"
							variant="outline"
							size="sm"
							class="w-full sm:w-auto"
							onclick={() => onOpenFailDialog(exec.id, exec.testCaseKey)}
						>
							{m.fail_add_detail()}
						</Button>
					{/if}
				</div>
				<div class="mb-3 border-b pb-3">
					<AttachmentManager
						referenceType="EXECUTION"
						referenceId={exec.id}
						editable={canExecute}
					/>
				</div>
				<!-- Issue Links for this execution -->
				{#if issueLinks.length > 0 || canExecute}
					<div class="border-t pt-3 mt-3">
						<div class="mb-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
							<h5 class="text-xs font-medium text-red-800 dark:text-red-300">
								{m.issue_link_title()}
							</h5>
							{#if canExecute}
								<Button
									type="button"
									variant="outline"
									size="sm"
									class="h-8 w-full text-xs sm:h-6 sm:w-auto"
									onclick={() => (showIssueLinkForm = !showIssueLinkForm)}
								>
									{m.issue_link_add()}
								</Button>
							{/if}
						</div>
						{#if showIssueLinkForm}
							<form
								onsubmit={(e) => {
									e.preventDefault();
									handleLinkIssue();
								}}
								class="mb-2 flex flex-col gap-2 sm:flex-row"
							>
								<Input
									placeholder={m.issue_link_url_placeholder()}
									type="url"
									bind:value={newIssueLinkUrl}
									required
									class="h-8 w-full text-xs sm:h-7 sm:flex-1"
								/>
								<Button
									type="submit"
									size="sm"
									class="h-8 w-full text-xs sm:h-7 sm:w-auto"
									disabled={linkingIssue || !newIssueLinkUrl.trim()}
								>
									{linkingIssue ? m.common_loading() : m.issue_link_add()}
								</Button>
							</form>
						{/if}
						{#each issueLinks as link (link.id)}
							<div
								class="flex flex-col gap-2 py-1 text-xs sm:flex-row sm:items-center sm:justify-between"
							>
								<div class="flex min-w-0 flex-wrap items-center gap-2">
									{#if link.issueKey}
										<span class="shrink-0 font-mono font-medium">{link.issueKey}</span>
									{/if}
									<a
										href={link.externalUrl}
										target="_blank"
										rel="noopener noreferrer"
										class="min-w-0 break-all text-primary hover:underline sm:truncate"
									>
										{link.title || link.externalUrl}
									</a>
									{#if link.status}
										<span class="shrink-0 rounded-full border px-1.5 py-0.5 text-xs"
											>{link.status}</span
										>
									{/if}
								</div>
								{#if canExecute}
									<button
										type="button"
										class="text-destructive hover:text-destructive/80 shrink-0"
										aria-label={m.aria_remove()}
										onclick={() => handleRemoveExecIssueLink(link.id)}
									>
										&times;
									</button>
								{/if}
							</div>
						{/each}
					</div>
				{/if}

				{#if failures.length === 0}
					<p class="text-muted-foreground text-sm">
						{m.fail_no_details()}
					</p>
				{:else}
					{#each failures as f (f.id)}
						<div class="rounded border bg-white p-3 dark:bg-gray-900">
							<div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
								<div class="min-w-0 space-y-1 text-sm">
									{#if f.errorMessage}
										<div class="break-words [overflow-wrap:anywhere]">
											<span class="font-medium">{m.fail_error()}:</span>
											{f.errorMessage}
										</div>
									{/if}
									{#if f.testMethod}
										<div class="break-words [overflow-wrap:anywhere]">
											<span class="font-medium">{m.fail_method()}:</span>
											{f.testMethod}
										</div>
									{/if}
									{#if f.failureEnvironment}
										<div class="break-words [overflow-wrap:anywhere]">
											<span class="font-medium">{m.common_environment()}:</span>
											{f.failureEnvironment}
										</div>
									{/if}
									{#if f.stackTrace}
										<details class="mt-2">
											<summary class="text-muted-foreground cursor-pointer text-xs"
												>{m.fail_stack_trace()}</summary
											>
											<pre
												class="mt-1 max-h-60 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap break-all">{f.stackTrace}</pre>
										</details>
									{/if}
									{#if f.comment}
										<div class="mt-1 break-words text-muted-foreground [overflow-wrap:anywhere]">
											{f.comment}
										</div>
									{/if}
								</div>
								{#if canExecute}
									<div class="flex flex-col gap-1 sm:flex-row">
										<Button
											type="button"
											variant="ghost"
											size="sm"
											class="h-8 w-full px-2 text-xs sm:h-7 sm:w-auto"
											onclick={() => onOpenEditFailure(f)}
										>
											{m.common_edit()}
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											class="h-8 w-full px-2 text-xs text-destructive hover:text-destructive sm:h-7 sm:w-auto"
											onclick={() => onOpenDeleteFailure(f.id)}
										>
											{m.common_delete()}
										</Button>
									</div>
								{/if}
							</div>
							<div class="text-muted-foreground mt-2 text-xs">
								{f.createdBy} &middot; {new Date(f.createdAt).toLocaleString()}
							</div>
							<div class="mt-3 border-t pt-3">
								<AttachmentManager
									referenceType="FAILURE"
									referenceId={f.id}
									editable={canExecute}
								/>
							</div>
						</div>
					{/each}
				{/if}
			</div>
		</td>
	</tr>
{/if}

<!-- Inline execution comments -->
{#if showComments}
	<tr>
		<td colspan="99">
			<div use:measureHeight={{ execId: -exec.id }} class="p-4">
				<CommentSection {currentUserId} {userRole} {commentUrl} />
			</div>
		</td>
	</tr>
{/if}
