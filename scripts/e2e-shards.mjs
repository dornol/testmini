#!/usr/bin/env node
// Splits the browser tests into shards of equal duration, not equal count: Playwright's own
// --shard cuts the file list into runs of the same number of tests, and the slow specs (the
// per-page sweeps) ended up together, so one shard took twice as long as another.
//
//   node scripts/e2e-shards.mjs <index> <total>          the spec files of one shard (1-based)
//   node scripts/e2e-shards.mjs --update <results.json>  refresh config/e2e-durations.json from
//                                                         Playwright JSON reports (one per shard)
//
// The files come from e2e/tests, so a new spec is placed without touching anything; until it has a
// recorded duration it counts as the median one.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DURATIONS_FILE = join(root, 'config', 'e2e-durations.json');
const SPEC_DIR = join(root, 'e2e', 'tests');

export function specFiles(dir = SPEC_DIR) {
	return readdirSync(dir)
		.filter((name) => name.endsWith('.spec.ts'))
		.sort();
}

/** @param {number[]} values */
function median(values) {
	if (values.length === 0) return 1;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Longest first, each file to the shard with the least work so far. Ties break by name and shard
 * number, so the same input always gives the same shards.
 * @param {string[]} files
 * @param {Record<string, number>} durations seconds per file
 * @param {number} total
 * @returns {string[][]}
 */
export function assign(files, durations, total) {
	const fallback = median(files.map((f) => durations[f]).filter((d) => d > 0));
	const weight = (/** @type {string} */ f) => (durations[f] > 0 ? durations[f] : fallback);
	const shards = Array.from({ length: total }, () => ({
		load: 0,
		files: /** @type {string[]} */ ([])
	}));
	const ordered = [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
	for (const file of ordered) {
		const target = shards.reduce((best, s) => (s.load < best.load ? s : best));
		target.files.push(file);
		target.load += weight(file);
	}
	return shards.map((s) => s.files.sort());
}

/**
 * Sums the time of every test per spec file in Playwright JSON reports.
 * @param {any[]} reports
 * @returns {Record<string, number>}
 */
export function durationsFromReports(reports) {
	/** @type {Record<string, number>} */
	const seconds = {};
	/** @param {any} suite */
	const visit = (suite) => {
		for (const spec of suite.specs ?? [])
			for (const test of spec.tests ?? [])
				for (const result of test.results ?? [])
					seconds[spec.file ?? suite.file] =
						(seconds[spec.file ?? suite.file] ?? 0) + result.duration / 1000;
		for (const child of suite.suites ?? []) visit(child);
	};
	for (const report of reports) for (const suite of report.suites ?? []) visit(suite);
	return Object.fromEntries(
		Object.entries(seconds)
			.map(
				([file, value]) =>
					/** @type {[string, number]} */ ([
						file.replace(/^.*tests\//, ''),
						Math.round(value * 10) / 10
					])
			)
			.sort(([a], [b]) => a.localeCompare(b))
	);
}

/**
 * New times replace old ones; a file the reports did not cover keeps its old time (a report of one
 * shard is not the whole suite); a spec that no longer exists is dropped.
 * @param {Record<string, number>} old
 * @param {Record<string, number>} fresh
 * @param {string[]} existing
 */
export function mergeDurations(old, fresh, existing) {
	const merged = { ...old, ...fresh };
	return Object.fromEntries(
		Object.entries(merged)
			.filter(([file]) => existing.includes(file))
			.sort(([a], [b]) => a.localeCompare(b))
	);
}

/** @param {string[]} argv */
function main(argv) {
	if (argv[0] === '--update') {
		if (argv.length < 2) throw new Error('--update needs at least one JSON report');
		const fresh = durationsFromReports(
			argv.slice(1).map((p) => JSON.parse(readFileSync(p, 'utf8')))
		);
		const old = JSON.parse(readFileSync(DURATIONS_FILE, 'utf8'));
		const files = mergeDurations(old.files, fresh, specFiles());
		writeFileSync(
			DURATIONS_FILE,
			`${JSON.stringify({ _comment: old._comment, files }, null, 1)}\n`
		);
		console.error(`Recorded ${Object.keys(files).length} spec files in config/e2e-durations.json`);
		return;
	}
	const [index, total] = argv.map(Number);
	if (
		!Number.isInteger(index) ||
		!Number.isInteger(total) ||
		total < 1 ||
		index < 1 ||
		index > total
	)
		throw new Error('Usage: e2e-shards.mjs <index> <total> (1-based, index <= total)');
	const { files: durations } = JSON.parse(readFileSync(DURATIONS_FILE, 'utf8'));
	const files = assign(specFiles(), durations, total)[index - 1];
	if (files.length === 0) throw new Error(`Shard ${index} of ${total} has no spec files`);
	// Playwright reads each argument as a pattern for the path, so this picks exactly these files.
	console.log(files.map((f) => `tests/${f}`).join(' '));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		main(process.argv.slice(2));
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		process.exitCode = 1;
	}
}
