import { describe, it, expect, vi } from 'vitest';
import {
	parseArgs,
	parseResults,
	buildRequest,
	summarize,
	describeFailure,
	main
} from '../../scripts/testmini-exec.mjs';

const ok = { automationKey: 'login', status: 'PASS' as const };

function io(over: { status?: number; body?: unknown; input?: string } = {}) {
	const logged: string[] = [];
	const errors: string[] = [];
	const fetchImpl = vi.fn(async () => ({
		ok: (over.status ?? 200) < 400,
		status: over.status ?? 200,
		text: async () =>
			typeof over.body === 'string'
				? over.body
				: JSON.stringify(over.body ?? { runId: 7, matched: 1, unmatched: [] })
	}));
	return {
		logged,
		errors,
		fetchImpl,
		deps: {
			fetchImpl,
			readInput: vi.fn(() => over.input ?? JSON.stringify([ok])),
			log: { log: (m: string) => logged.push(m), error: (m: string) => errors.push(m) }
		}
	};
}

const env = { TESTMINI_URL: 'https://qa.example.com', TESTMINI_API_KEY: 'tmk_secretsecret' };

describe('parseArgs', () => {
	it('reads the address and key from the environment, flags override them', () => {
		expect(parseArgs(['--file', 'r.json'], env)).toMatchObject({
			file: 'r.json',
			url: 'https://qa.example.com',
			key: 'tmk_secretsecret'
		});
		expect(parseArgs(['--url', 'http://x', '--key', 'k'], env)).toMatchObject({
			url: 'http://x',
			key: 'k'
		});
	});

	it('takes a run number and refuses anything else, or a name beside it', () => {
		expect(parseArgs(['--run', '123'], env).run).toBe('123');
		for (const bad of ['0', '-1', '1.5', 'abc', '12x'])
			expect(() => parseArgs(['--run', bad], env)).toThrow('--run needs a run number');
		expect(() => parseArgs(['--run', '5', '--name', 'x'], env)).toThrow('--name cannot be used');
	});

	it('rejects unknown options and flags without a value', () => {
		expect(() => parseArgs(['--nope'], env)).toThrow('Unknown option: --nope');
		expect(() => parseArgs(['--file'], env)).toThrow('--file needs a value');
	});
});

describe('parseResults', () => {
	it('accepts an array or an object with results', () => {
		expect(parseResults(JSON.stringify([ok]))).toEqual([ok]);
		expect(parseResults(JSON.stringify({ results: [ok] }))).toEqual([ok]);
	});

	it.each([
		['not json', 'The results are not valid JSON'],
		['[]', 'non-empty array'],
		['{"a":1}', 'non-empty array'],
		[JSON.stringify([{ status: 'PASS' }]), 'results[0].automationKey'],
		[JSON.stringify([{ automationKey: ' ', status: 'PASS' }]), 'results[0].automationKey'],
		[JSON.stringify([ok, { automationKey: 'b', status: 'pass' }]), 'results[1].status']
	])('rejects %s', (text, message) => {
		expect(() => parseResults(text)).toThrow(message);
	});
});

describe('buildRequest', () => {
	const options = { url: 'https://qa.example.com', key: 'tmk_k', name: 'CI #1', environment: 'QA' };

	it('sends a JSON body with the key as a bearer token', () => {
		const { url, init } = buildRequest(options, [ok]);
		expect(url).toBe('https://qa.example.com/api/automation/results');
		expect(init.headers).toEqual({
			Authorization: 'Bearer tmk_k',
			'Content-Type': 'application/json'
		});
		expect(JSON.parse(init.body)).toEqual({ results: [ok], runName: 'CI #1', environment: 'QA' });
	});

	it('sends the run number as a number', () => {
		const { init } = buildRequest({ url: 'https://h.example', key: 'k', run: '42' }, [ok]);
		expect(JSON.parse(init.body)).toEqual({ results: [ok], runId: 42 });
	});

	it('leaves out the optional fields and keeps a path prefix', () => {
		const { url, init } = buildRequest({ url: 'https://h.example/testmini', key: 'k' }, [ok]);
		expect(url).toBe('https://h.example/testmini/api/automation/results');
		expect(JSON.parse(init.body)).toEqual({ results: [ok] });
	});
});

describe('summarize', () => {
	const response = { runId: 7, matched: 1, unmatched: ['ghost'] };

	it('lists unmatched keys and exits 0, or 2 under --strict', () => {
		expect(summarize(response, false)).toEqual({
			lines: ['Run 7: 1 matched, 1 unmatched', '  no test case for automation key: ghost'],
			exitCode: 0
		});
		expect(summarize(response, true).exitCode).toBe(2);
		expect(summarize({ ...response, unmatched: [] }, true).exitCode).toBe(0);
	});
});

describe('summarize for an existing run', () => {
	const response = { runId: 7, matched: 1, unmatched: [], notInRun: ['not-added'] };

	it('names the cases the run does not contain, and --strict counts them', () => {
		expect(summarize(response, false)).toEqual({
			lines: [
				'Run 7: 1 matched, 0 unmatched, 1 not in the run',
				'  test case is not in the run: not-added'
			],
			exitCode: 0
		});
		expect(summarize(response, true).exitCode).toBe(2);
		expect(summarize({ ...response, notInRun: [] }, true).exitCode).toBe(0);
	});
});

describe('describeFailure', () => {
	it('uses the server message and hints at the key on 401', () => {
		expect(describeFailure(401, JSON.stringify({ message: 'Unauthorized' }))).toBe(
			'The server answered 401: Unauthorized (check the API key and that it belongs to the project)'
		);
	});

	it('hints at splitting the file on 413', () => {
		expect(describeFailure(413, JSON.stringify({ error: 'Request body too large' }))).toContain(
			'several smaller files'
		);
	});

	it('falls back to the text and cuts it short', () => {
		expect(describeFailure(502, '<html>bad gateway</html>')).toContain('<html>bad gateway</html>');
		expect(describeFailure(500, 'x'.repeat(1000)).length).toBeLessThan(400);
	});
});

describe('main', () => {
	it('sends the results and prints a summary', async () => {
		const { deps, logged, errors, fetchImpl } = io();
		expect(await main(['--file', 'r.json'], env, deps)).toBe(0);
		expect(logged).toEqual(['Run 7: 1 matched, 0 unmatched']);
		expect(errors).toEqual([]);
		expect(fetchImpl).toHaveBeenCalledOnce();
	});

	it('reads stdin for "-"', async () => {
		const { deps } = io();
		await main(['--file', '-'], env, deps);
		expect(deps.readInput).toHaveBeenCalledWith(0, 'utf8');
	});

	it('exits 2 under --strict when a key matched nothing', async () => {
		const { deps } = io({ body: { runId: 7, matched: 0, unmatched: ['ghost'] } });
		expect(await main(['--file', 'r.json', '--strict'], env, deps)).toBe(2);
	});

	it.each([
		[['--file', 'r.json'], {}, 'The address is missing'],
		[['--file', 'r.json'], { TESTMINI_URL: 'https://x' }, 'The API key is missing'],
		[[], env, '--file is required'],
		[['--bogus'], env, 'Unknown option']
	])('exits 1 without calling the server: %j', async (argv, environment, message) => {
		const { deps, errors, fetchImpl } = io();
		expect(await main(argv, environment, deps)).toBe(1);
		expect(errors.join('\n')).toContain(message);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('exits 1 on invalid results without calling the server', async () => {
		const { deps, errors, fetchImpl } = io({ input: '[]' });
		expect(await main(['--file', 'r.json'], env, deps)).toBe(1);
		expect(errors[0]).toContain('non-empty array');
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('refuses a request over 1 MiB before calling the server and says to split it', async () => {
		const big = Array.from({ length: 30 }, (_, i) => ({
			automationKey: `k${i}`,
			status: 'FAIL' as const,
			errorMessage: 'x'.repeat(40_000)
		}));
		const { deps, errors, fetchImpl } = io({ input: JSON.stringify(big) });
		expect(await main(['--file', 'r.json'], env, deps)).toBe(1);
		expect(errors[0]).toMatch(/over the server's 1 MiB limit.*30 entries/);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('counts bytes, not characters, against the limit', async () => {
		// 300k three-byte characters are 900 KB as bytes but 300k as characters: stays under.
		// 400k of them are 1.2 MB as bytes, over the limit although under 1M characters.
		const entry = (n: number) => [
			{ automationKey: 'k', status: 'FAIL' as const, errorMessage: '한'.repeat(n) }
		];
		const small = io({ input: JSON.stringify(entry(300_000)) });
		expect(await main(['--file', 'r.json'], env, small.deps)).toBe(0);
		const big = io({ input: JSON.stringify(entry(400_000)) });
		expect(await main(['--file', 'r.json'], env, big.deps)).toBe(1);
		expect(big.fetchImpl).not.toHaveBeenCalled();
	});

	it('exits 1 on a server error and hides the key if the server echoes it', async () => {
		const { deps, errors, logged } = io({
			status: 401,
			body: { message: 'Bad key tmk_secretsecret' }
		});
		expect(await main(['--file', 'r.json'], env, deps)).toBe(1);
		expect(logged).toEqual([]);
		expect(errors[0]).toContain('401');
		expect(errors.join('\n')).not.toContain('tmk_secretsecret');
		expect(errors[0]).toContain('Bad key ***');
	});

	it('exits 1 when the request itself fails', async () => {
		const { deps, errors } = io();
		deps.fetchImpl.mockRejectedValue(new Error('fetch failed'));
		expect(await main(['--file', 'r.json'], env, deps)).toBe(1);
		expect(errors).toEqual(['fetch failed']);
	});
});
