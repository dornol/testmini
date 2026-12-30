import { describe, it, expect } from 'vitest';
import { parseArgs } from '../../scripts/e2e-clean.mjs';

describe('e2e-clean parseArgs', () => {
	it('needs a day, and deletes only with --yes', () => {
		expect(parseArgs(['--since', '2026-11-01'])).toEqual({ since: '2026-11-01', yes: false });
		expect(parseArgs(['--since', '2026-11-01', '--yes'])).toEqual({
			since: '2026-11-01',
			yes: true
		});
	});

	it.each([
		[[]],
		[['--yes']],
		[['--since']],
		[['--since', 'soon']],
		[['--since', '2026-13-45']],
		[['--since', '2026-11']]
	])('refuses %j: without a valid day it would not know what to delete', (argv) => {
		expect(() => parseArgs(argv)).toThrow('--since needs a day');
	});

	it('refuses unknown options', () => {
		expect(() => parseArgs(['--since', '2026-11-01', '--all'])).toThrow('Unknown option: --all');
	});
});
