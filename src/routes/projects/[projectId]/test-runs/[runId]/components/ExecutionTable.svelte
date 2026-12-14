<script lang="ts">
	import TouchCheckbox from '#lib/components/TouchCheckbox.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { statusColorBg, executionStatusLabel } from '#lib/execution-status.ts';
	import PriorityBadge from '#lib/components/PriorityBadge.svelte';
	import AttachmentManager from '#lib/components/AttachmentManager.svelte';
	import CommentSection from '#lib/components/CommentSection.svelte';
	import ExecutionRow from './ExecutionRow.svelte';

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
		executions: Execution[];
		failures: FailureRecord[];
		canExecute: boolean;
		projectPriorities: {
			id: number;
			name: string;
			color: string;
			position: number;
			isDefault: boolean;
		}[];
		selectedPending: Set<number>;
		allPendingSelected: boolean;
		pendingExecutions: Execution[];
		projectId: number;
		runId: number;
		currentUserId: string;
		userRole: string;
		onTogglePendingAll: () => void;
		onTogglePending: (id: number) => void;
		onOpenFailDialog: (execId: number, key: string) => void;
		onOpenEditFailure: (f: FailureRecord) => void;
		onOpenDeleteFailure: (id: number) => void;
		onScrollContainerBind: (el: HTMLDivElement) => void;
	}

	let {
		executions,
		failures,
		canExecute,
		projectPriorities,
		selectedPending,
		allPendingSelected,
		pendingExecutions,
		projectId,
		runId,
		currentUserId,
		userRole,
		onTogglePendingAll,
		onTogglePending,
		onOpenFailDialog,
		onOpenEditFailure,
		onOpenDeleteFailure,
		onScrollContainerBind
	}: Props = $props();

	function getPriorityColor(name: string): string {
		return projectPriorities.find((p) => p.name === name)?.color ?? '#6b7280';
	}

	// Virtual scroll constants & state
	const DESKTOP_ROW_HEIGHT = 44;
	const COMPACT_ROW_HEIGHT = 68;
	const STATUS_DROPDOWN_WIDTH = 120;
	const STATUS_DROPDOWN_HEIGHT = 196;
	const STATUS_DROPDOWN_MARGIN = 8;
	const OVERSCAN = 10;

	let isCompact = $state(false);
	let scrollContainer = $state<HTMLDivElement | undefined>(undefined);
	let scrollTop = $state(0);
	let viewportHeight = $state(0);
	let expandedHeights = new SvelteMap<number, number>();
	const rowHeight = $derived(isCompact ? COMPACT_ROW_HEIGHT : DESKTOP_ROW_HEIGHT);

	$effect(() => {
		const mq = window.matchMedia('(max-width: 767px)');
		isCompact = mq.matches;
		const update = () => {
			isCompact = mq.matches;
		};
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});

	// Status dropdown state
	let statusDropdown = $state<{
		execId: number;
		currentStatus: string;
		x: number;
		y: number;
		tcKey: string;
	} | null>(null);

	const allStatuses = ['PENDING', 'PASS', 'FAIL', 'BLOCKED', 'SKIPPED'];

	let viewFailuresExecId = $state<number | null>(null);
	let commentOpenExecId = $state<number | null>(null);
	let updatingExecId = $state<number | null>(null);

	// Pass scroll container ref to parent via callback
	function setupScrollContainer(node: HTMLDivElement) {
		scrollContainer = node;
		onScrollContainerBind(node);

		const ro = new ResizeObserver((entries) => {
			viewportHeight = entries[0].contentRect.height;
		});
		ro.observe(node);

		return {
			destroy() {
				ro.disconnect();
			}
		};
	}

	// Cumulative offset array for variable-height rows
	const rowOffsets = $derived.by(() => {
		const offsets = [0];
		for (let i = 0; i < executions.length; i++) {
			const exec = executions[i];
			let h = rowHeight;
			if (exec.status === 'FAIL' && viewFailuresExecId === exec.id) {
				h += expandedHeights.get(exec.id) ?? 300;
			}
			if (commentOpenExecId === exec.id) {
				h += expandedHeights.get(-exec.id) ?? 400;
			}
			offsets.push(offsets[i] + h);
		}
		return offsets;
	});

	const totalHeight = $derived(rowOffsets[executions.length] ?? 0);

	// Binary search to find first row at or after a given offset
	function findRowIndex(offsets: number[], target: number): number {
		let lo = 0;
		let hi = offsets.length - 1;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (offsets[mid] < target) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}

	const startIndex = $derived(Math.max(0, findRowIndex(rowOffsets, scrollTop) - OVERSCAN));
	const endIndex = $derived(
		Math.min(executions.length, findRowIndex(rowOffsets, scrollTop + viewportHeight) + OVERSCAN)
	);
	const visibleExecutions = $derived(executions.slice(startIndex, endIndex));
	const topSpacerHeight = $derived(rowOffsets[startIndex] ?? 0);
	const bottomSpacerHeight = $derived(totalHeight - (rowOffsets[endIndex] ?? totalHeight));

	function handleScroll(e: Event) {
		const target = e.currentTarget as HTMLDivElement;
		scrollTop = target.scrollTop;
		viewportHeight = target.clientHeight;
	}

	// Measure expanded failure detail height — used as a Svelte action
	function measureHeight(node: HTMLElement, params: { execId: number }) {
		const observer = new ResizeObserver((entries) => {
			const h = entries[0].contentRect.height;
			if (h > 0 && expandedHeights.get(params.execId) !== h) {
				expandedHeights.set(params.execId, h);
			}
		});
		observer.observe(node);
		return {
			destroy() {
				observer.disconnect();
			}
		};
	}

	function getFailures(executionId: number) {
		return failures.filter((f) => f.testExecutionId === executionId);
	}

	function toggleStatusDropdown(exec: Execution, event: MouseEvent) {
		event.stopPropagation();
		if (statusDropdown?.execId === exec.id) {
			statusDropdown = null;
		} else {
			const el = event.currentTarget as HTMLElement;
			const rect = el.getBoundingClientRect();
			const halfWidth = STATUS_DROPDOWN_WIDTH / 2;
			const minX = halfWidth + STATUS_DROPDOWN_MARGIN;
			const maxX = window.innerWidth - halfWidth - STATUS_DROPDOWN_MARGIN;
			const x = Math.min(Math.max(rect.left + rect.width / 2, minX), maxX);
			const below = rect.bottom + 4;
			const above = rect.top - STATUS_DROPDOWN_HEIGHT - 4;
			const y =
				below + STATUS_DROPDOWN_HEIGHT > window.innerHeight - STATUS_DROPDOWN_MARGIN &&
				above >= STATUS_DROPDOWN_MARGIN
					? above
					: Math.max(STATUS_DROPDOWN_MARGIN, below);
			statusDropdown = {
				execId: exec.id,
				currentStatus: exec.status,
				x,
				y,
				tcKey: exec.testCaseKey
			};
		}
	}

	async function changeExecutionStatus(execId: number, newStatus: string, tcKey: string) {
		if (newStatus === 'FAIL') {
			statusDropdown = null;
			onOpenFailDialog(execId, tcKey);
			return;
		}
		statusDropdown = null;
		updatingExecId = execId;
		const formData = new FormData();
		formData.set('executionId', String(execId));
		formData.set('status', newStatus);
		try {
			const res = await fetch(`?/updateStatus`, { method: 'POST', body: formData });
			if (res.ok) {
				const savedScroll = scrollContainer?.scrollTop ?? 0;
				await invalidateAll();
				await tick();
				if (scrollContainer) scrollContainer.scrollTop = savedScroll;
			} else {
				toast.error(m.error_operation_failed());
			}
		} catch {
			toast.error(m.error_operation_failed());
		} finally {
			updatingExecId = null;
		}
	}

	function handleToggleViewFailures(execId: number) {
		if (viewFailuresExecId === execId) {
			expandedHeights.delete(execId);
			viewFailuresExecId = null;
		} else {
			viewFailuresExecId = execId;
		}
	}

	function handleToggleComments(execId: number) {
		if (commentOpenExecId === execId) {
			expandedHeights.delete(-execId);
			commentOpenExecId = null;
		} else {
			commentOpenExecId = execId;
		}
	}

	function handleDropdownKeydown(event: KeyboardEvent) {
		if (!statusDropdown) return;
		const items = Array.from(
			document.querySelectorAll<HTMLButtonElement>('[data-status-dropdown] button')
		);
		const current = document.activeElement as HTMLElement;
		const idx = items.indexOf(current as HTMLButtonElement);

		if (event.key === 'Escape') {
			event.preventDefault();
			statusDropdown = null;
		} else if (event.key === 'ArrowDown') {
			event.preventDefault();
			const next = idx < items.length - 1 ? idx + 1 : 0;
			items[next]?.focus();
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			const prev = idx > 0 ? idx - 1 : items.length - 1;
			items[prev]?.focus();
		}
	}

	// Auto-focus first item when dropdown opens
	$effect(() => {
		if (statusDropdown) {
			tick().then(() => {
				const first = document.querySelector<HTMLButtonElement>('[data-status-dropdown] button');
				first?.focus();
			});
		}
	});

	export function closeStatusDropdown() {
		statusDropdown = null;
	}

	export function getScrollContainer() {
		return scrollContainer;
	}
</script>

<!-- Desktop executions table with virtual scroll -->
<Card.Root class="hidden md:flex">
	<div
		use:setupScrollContainer
		class="overflow-auto"
		style="max-height: calc(100vh - 340px);"
		onscroll={handleScroll}
	>
		<table class="min-w-[760px] w-full table-fixed caption-bottom text-sm">
			<thead class="sticky top-0 z-10 bg-background [&_tr]:border-b">
				<tr>
					{#if canExecute && pendingExecutions.length > 0}
						<th
							scope="col"
							class="text-foreground h-10 w-10 bg-clip-padding px-2 text-start align-middle font-medium whitespace-nowrap"
						>
							<TouchCheckbox
								dense
								checked={allPendingSelected}
								onchange={onTogglePendingAll}
								aria-label={m.aria_select_all()}
							/>
						</th>
					{/if}
					<th
						scope="col"
						class="text-foreground h-10 bg-clip-padding px-2 text-start align-middle font-medium whitespace-nowrap sm:w-28"
						><span class="sm:hidden">{m.reports_test_case()}</span><span class="hidden sm:inline"
							>{m.common_key()}</span
						></th
					>
					<th
						scope="col"
						class="text-foreground hidden h-10 bg-clip-padding px-2 text-start align-middle font-medium whitespace-nowrap sm:table-cell"
						>{m.common_title()}</th
					>
					<th
						scope="col"
						class="text-foreground hidden h-10 w-24 bg-clip-padding px-2 text-start align-middle font-medium whitespace-nowrap sm:table-cell"
						>{m.common_priority()}</th
					>
					<th
						scope="col"
						class="text-foreground hidden h-10 w-28 bg-clip-padding px-2 text-start align-middle font-medium whitespace-nowrap sm:table-cell"
						>{m.common_status()}</th
					>
					<th
						scope="col"
						class="text-foreground hidden h-10 w-32 bg-clip-padding px-2 text-start align-middle font-medium whitespace-nowrap sm:table-cell"
						>{m.run_executed_by()}</th
					>
					<th
						scope="col"
						class="text-foreground hidden h-10 w-20 bg-clip-padding px-2 text-start align-middle font-medium whitespace-nowrap sm:table-cell"
						>{m.exec_duration()}</th
					>
					<th scope="col" class="hidden h-10 w-10 bg-clip-padding px-1 sm:table-cell"></th>
				</tr>
			</thead>
			<tbody class="[&_tr:last-child]:border-0">
				<tr style="height: {topSpacerHeight}px"><td colspan="99"></td></tr>
				{#each visibleExecutions as exec (exec.id)}
					<ExecutionRow
						{exec}
						failures={getFailures(exec.id)}
						{canExecute}
						showCheckbox={canExecute && pendingExecutions.length > 0}
						isSelected={selectedPending.has(exec.id)}
						isUpdating={updatingExecId === exec.id}
						priorityColor={getPriorityColor(exec.testCasePriority)}
						{viewFailuresExecId}
						{commentOpenExecId}
						{projectId}
						{runId}
						{currentUserId}
						{userRole}
						onToggleSelect={onTogglePending}
						onToggleStatusDropdown={toggleStatusDropdown}
						onToggleViewFailures={handleToggleViewFailures}
						onToggleComments={handleToggleComments}
						{onOpenFailDialog}
						{onOpenEditFailure}
						{onOpenDeleteFailure}
						{measureHeight}
					/>
				{/each}
				<tr style="height: {bottomSpacerHeight}px"><td colspan="99"></td></tr>
			</tbody>
		</table>
	</div>
</Card.Root>

<!-- Compact execution list -->
{#if isCompact}
	<div class="space-y-2 md:hidden">
		{#each executions as exec (exec.id)}
			{@const failuresForExec = getFailures(exec.id)}
			<Card.Root class="gap-2 rounded-lg py-3">
				<Card.Content class="space-y-3">
					<div class="flex items-start justify-between gap-3">
						<div class="min-w-0">
							<div class="flex items-center gap-2">
								{#if canExecute && pendingExecutions.length > 0 && exec.status === 'PENDING'}
									<TouchCheckbox
										dense
										checked={selectedPending.has(exec.id)}
										onchange={() => onTogglePending(exec.id)}
										aria-label={m.aria_select_item({ item: exec.testCaseKey })}
									/>
								{/if}
								<p class="font-mono text-xs text-muted-foreground">{exec.testCaseKey}</p>
							</div>
							<p class="mt-1 line-clamp-2 font-medium leading-snug">{exec.testCaseTitle}</p>
							<p class="mt-1 text-xs text-muted-foreground">v{exec.versionNo}</p>
						</div>
						{#if canExecute}
							<button
								type="button"
								data-status-dropdown
								class="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium cursor-pointer hover:ring-1 hover:ring-ring/30 transition-all {statusColorBg(
									exec.status
								)}"
								class:underline={exec.status === 'FAIL' && failuresForExec.length > 0}
								class:opacity-50={updatingExecId === exec.id}
								disabled={updatingExecId === exec.id}
								onclick={(e) => toggleStatusDropdown(exec, e)}
							>
								{executionStatusLabel(exec.status)}
								{#if exec.status === 'FAIL' && failuresForExec.length > 0}
									({failuresForExec.length})
								{/if}
							</button>
						{:else}
							<button
								type="button"
								class="inline-flex shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium {statusColorBg(
									exec.status
								)}"
								onclick={() => {
									if (exec.status === 'FAIL') {
										handleToggleViewFailures(exec.id);
									}
								}}
								class:cursor-pointer={exec.status === 'FAIL'}
								class:underline={exec.status === 'FAIL' && failuresForExec.length > 0}
							>
								{executionStatusLabel(exec.status)}
								{#if exec.status === 'FAIL' && failuresForExec.length > 0}
									({failuresForExec.length})
								{/if}
							</button>
						{/if}
					</div>
					<div class="flex items-center justify-between gap-3">
						<PriorityBadge
							name={exec.testCasePriority}
							color={getPriorityColor(exec.testCasePriority)}
						/>
						<div class="flex flex-wrap justify-end gap-1">
							{#if exec.status === 'FAIL' && failuresForExec.length > 0}
								<button
									type="button"
									class="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
									class:text-primary={viewFailuresExecId === exec.id}
									onclick={() => handleToggleViewFailures(exec.id)}
								>
									{m.fail_details()}
								</button>
							{/if}
							<button
								type="button"
								class="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
								class:text-primary={commentOpenExecId === exec.id}
								aria-label={m.exec_comment_title()}
								onclick={() => handleToggleComments(exec.id)}
							>
								{m.exec_comment_title()}
							</button>
						</div>
					</div>

					{#if exec.status === 'FAIL' && viewFailuresExecId === exec.id}
						<div class="space-y-3 rounded-md bg-red-50 p-3 dark:bg-red-950/30">
							<div class="flex items-center justify-between gap-3">
								<h4 class="text-sm font-medium text-red-800 dark:text-red-300">
									{m.fail_details()}
								</h4>
								{#if canExecute}
									<Button
										type="button"
										variant="outline"
										size="sm"
										class="h-8 shrink-0 text-xs"
										onclick={() => onOpenFailDialog(exec.id, exec.testCaseKey)}
									>
										{m.fail_add_detail()}
									</Button>
								{/if}
							</div>

							<div class="border-b pb-3">
								<AttachmentManager
									referenceType="EXECUTION"
									referenceId={exec.id}
									editable={canExecute}
								/>
							</div>

							{#if failuresForExec.length === 0}
								<p class="text-sm text-muted-foreground">{m.fail_no_details()}</p>
							{:else}
								{#each failuresForExec as f (f.id)}
									<div class="rounded border bg-white p-3 dark:bg-gray-900">
										<div class="space-y-2 text-sm">
											{#if f.errorMessage}
												<div class="break-words">
													<span class="font-medium">{m.fail_error()}:</span>
													{f.errorMessage}
												</div>
											{/if}
											{#if f.testMethod}
												<div class="break-words">
													<span class="font-medium">{m.fail_method()}:</span>
													{f.testMethod}
												</div>
											{/if}
											{#if f.failureEnvironment}
												<div class="break-words">
													<span class="font-medium">{m.common_environment()}:</span>
													{f.failureEnvironment}
												</div>
											{/if}
											{#if f.stackTrace}
												<details>
													<summary class="cursor-pointer text-xs text-muted-foreground">
														{m.fail_stack_trace()}
													</summary>
													<pre
														class="mt-1 max-h-60 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap break-all">{f.stackTrace}</pre>
												</details>
											{/if}
											{#if f.comment}
												<div class="break-words text-muted-foreground">{f.comment}</div>
											{/if}
										</div>
										{#if canExecute}
											<div class="mt-3 flex flex-wrap justify-end gap-2">
												<Button
													type="button"
													variant="ghost"
													size="sm"
													class="h-8 text-xs"
													onclick={() => onOpenEditFailure(f)}
												>
													{m.common_edit()}
												</Button>
												<Button
													type="button"
													variant="ghost"
													size="sm"
													class="h-8 text-xs text-destructive hover:text-destructive"
													onclick={() => onOpenDeleteFailure(f.id)}
												>
													{m.common_delete()}
												</Button>
											</div>
										{/if}
										<div class="mt-2 text-xs text-muted-foreground">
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
					{/if}

					{#if commentOpenExecId === exec.id}
						<div class="rounded-md border p-3">
							<CommentSection
								{currentUserId}
								{userRole}
								commentUrl={`/api/projects/${projectId}/test-runs/${runId}/executions/${exec.id}/comments`}
							/>
						</div>
					{/if}
				</Card.Content>
			</Card.Root>
		{/each}
	</div>
{/if}

<!-- Fixed-position status dropdown -->
{#if statusDropdown}
	<div
		data-status-dropdown
		role="menu"
		aria-label={m.aria_status_options()}
		tabindex="-1"
		class="fixed z-[9999] max-h-[calc(100dvh-1rem)] w-[120px] overflow-y-auto rounded-md border bg-popover py-1 shadow-lg"
		style="left: {statusDropdown.x}px; top: {statusDropdown.y}px; transform: translateX(-50%);"
		onkeydown={handleDropdownKeydown}
	>
		{#each allStatuses as s (s)}
			<button
				type="button"
				role="menuitem"
				class="block w-full px-3 py-1.5 text-left text-xs hover:bg-muted {statusColorBg(s)} {s ===
				statusDropdown.currentStatus
					? 'font-bold bg-muted/50'
					: ''}"
				onclick={() => changeExecutionStatus(statusDropdown!.execId, s, statusDropdown!.tcKey)}
			>
				{executionStatusLabel(s)}
				{#if s === statusDropdown.currentStatus}
					<svg
						xmlns="http://www.w3.org/2000/svg"
						width="12"
						height="12"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.5"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="inline ml-1"><polyline points="20 6 9 17 4 12" /></svg
					>
				{/if}
			</button>
		{/each}
		{#if statusDropdown.currentStatus === 'FAIL'}
			<div class="border-t my-1"></div>
			<button
				type="button"
				class="block w-full px-3 py-1.5 text-left text-xs hover:bg-muted text-muted-foreground"
				onclick={() => {
					const execId = statusDropdown!.execId;
					handleToggleViewFailures(execId);
					statusDropdown = null;
				}}
			>
				{m.fail_details()}
			</button>
		{/if}
	</div>
{/if}
