import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
	assign,
	specFiles,
	durationsFromReports,
	mergeDurations,
	DURATIONS_FILE
} from '../../scripts/e2e-shards.mjs';

const load = (shard: string[], durations: Record<string, number>) =>
	shard.reduce((sum, file) => sum + (durations[file] ?? 0), 0);

describe('assign', () => {
	const durations = { 'a.ts': 100, 'b.ts': 90, 'c.ts': 60, 'd.ts': 50, 'e.ts': 40, 'f.ts': 10 };
	const files = Object.keys(durations);

	it('gives every file to exactly one shard', () => {
		const shards = assign(files, durations, 3);
		expect(shards.flat().sort()).toEqual([...files].sort());
	});

	it('balances by duration, not by count', () => {
		const loads = assign(files, durations, 2).map((s) => load(s, durations));
		// Cutting the list in half by count gives 250 against 100. By duration it is 190 against 160.
		expect(Math.max(...loads)).toBeLessThanOrEqual(190);
		expect(Math.min(...loads)).toBeGreaterThanOrEqual(160);
	});

	it('is the same for the same input', () => {
		expect(assign(files, durations, 3)).toEqual(assign([...files].reverse(), durations, 3));
	});

	it('counts a file with no recorded time as the median one', () => {
		const shards = assign([...files, 'new.ts'], durations, 3);
		const placed = shards.findIndex((s) => s.includes('new.ts'));
		// The median of the known times is 55: it goes where the least work is, not to the front.
		const others = shards.map((s) =>
			load(
				s.filter((f) => f !== 'new.ts'),
				durations
			)
		);
		expect(others[placed]).toBe(Math.min(...others));
	});

	it('works when no time is known at all', () => {
		const shards = assign(['x.ts', 'y.ts', 'z.ts', 'w.ts'], {}, 2);
		expect(shards.map((s) => s.length)).toEqual([2, 2]);
	});
});

describe('durationsFromReports', () => {
	const report = {
		suites: [
			{
				file: 'tests/one.spec.ts',
				suites: [
					{
						file: 'tests/one.spec.ts',
						specs: [
							{
								file: 'tests/one.spec.ts',
								tests: [{ results: [{ duration: 1500 }, { duration: 500 }] }]
							},
							{ file: 'tests/one.spec.ts', tests: [{ results: [{ duration: 1000 }] }] }
						]
					}
				]
			},
			{
				file: 'tests/two.spec.ts',
				specs: [{ file: 'tests/two.spec.ts', tests: [{ results: [{ duration: 250 }] }] }]
			}
		]
	};

	it('sums every attempt of every test per file, in seconds', () => {
		expect(durationsFromReports([report])).toEqual({ 'one.spec.ts': 3, 'two.spec.ts': 0.3 });
	});

	it('adds up the reports of several shards', () => {
		expect(durationsFromReports([report, report])['one.spec.ts']).toBe(6);
	});
});

describe('mergeDurations', () => {
	it('takes new times, keeps the old ones a report did not cover, drops specs that are gone', () => {
		expect(
			mergeDurations({ 'a.ts': 10, 'b.ts': 20, 'gone.ts': 5 }, { 'a.ts': 12, 'c.ts': 3 }, [
				'a.ts',
				'b.ts',
				'c.ts'
			])
		).toEqual({ 'a.ts': 12, 'b.ts': 20, 'c.ts': 3 });
	});
});

describe('the real specs', () => {
	const files = specFiles();
	const { files: durations } = JSON.parse(readFileSync(DURATIONS_FILE, 'utf8'));

	it.each([1, 2, 3, 4, 5, 6])('%i shards cover every spec file once, none empty', (total) => {
		const shards = assign(files, durations, total);
		expect(shards.every((s) => s.length > 0)).toBe(true);
		expect(shards.flat().sort()).toEqual(files);
	});

	it('knows only specs that still exist', () => {
		expect(Object.keys(durations).filter((f) => !files.includes(f))).toEqual([]);
	});

	it('keeps the 4 shards within a fifth of each other', () => {
		const loads = assign(files, durations, 4).map((s) => load(s, durations));
		expect(Math.max(...loads) / Math.min(...loads)).toBeLessThan(1.2);
	});
});
