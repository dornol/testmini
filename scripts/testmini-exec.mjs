#!/usr/bin/env node
// Sends test results to testmini from a script or a CI job: `POST /api/automation/results`
// with a project API key. The server creates a run, matches each result to a test case by
// its automation key, and completes the run.
//
//   node scripts/testmini-exec.mjs --file results.json [--name "CI #42"] [--env QA] [--strict]
//   some-test-runner --json | node scripts/testmini-exec.mjs --file -
//
// The address and key come from --url / --key or TESTMINI_URL / TESTMINI_API_KEY. Prefer the
// environment variable for the key: command-line arguments show up in process listings.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * @typedef {{ file?: string, url?: string, key?: string, name?: string, environment?: string, run?: string, strict?: boolean, help?: boolean }} Options
 * @typedef {{ automationKey: string, status: 'PASS' | 'FAIL' | 'SKIP', errorMessage?: string, duration?: number }} Result
 */

export const USAGE = `Usage: testmini-exec --file <results.json | -> [options]

  --file <path|->   JSON: an array of results, or { "results": [...] }. "-" reads stdin.
                    A result is { "automationKey", "status": "PASS|FAIL|SKIP", "errorMessage"?, "duration"? }
  --url <address>   testmini address (or TESTMINI_URL)
  --key <api key>   project API key (or TESTMINI_API_KEY, preferred)
  --name <text>     run name
  --env <name>      environment name
  --run <id>        record into this existing run (still open) instead of creating one
  --strict          exit 2 when a result matched no test case
  --help            show this text

Exit code: 0 sent, 1 failed (arguments, file or server), 2 sent but --strict found unmatched keys.`;

const STATUSES = new Set(['PASS', 'FAIL', 'SKIP']);

/** @param {string[]} argv @param {Record<string, string | undefined>} env */
export function parseArgs(argv, env) {
	/** @type {Options} */
	const options = {
		file: undefined,
		url: env.TESTMINI_URL,
		key: env.TESTMINI_API_KEY,
		name: undefined,
		environment: undefined,
		run: undefined,
		strict: false,
		help: false
	};
	/** @type {Record<string, 'file' | 'url' | 'key' | 'name' | 'environment' | 'run'>} */
	const valueFlags = {
		'--file': 'file',
		'--url': 'url',
		'--key': 'key',
		'--name': 'name',
		'--env': 'environment',
		'--run': 'run'
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--strict') options.strict = true;
		else if (arg === '--help' || arg === '-h') options.help = true;
		else if (arg in valueFlags) {
			const value = argv[++i];
			if (value === undefined) throw new Error(`${arg} needs a value`);
			options[valueFlags[arg]] = value;
		} else throw new Error(`Unknown option: ${arg}`);
	}
	if (options.run !== undefined && !/^[1-9]\d*$/.test(options.run))
		throw new Error('--run needs a run number, such as 123');
	if (options.run !== undefined && options.name)
		throw new Error('--name cannot be used with --run: the run already has a name');
	return options;
}

/** Accepts an array of results or an object with a `results` array. Throws on anything else. */
/** @param {string} text @returns {Result[]} */
export function parseResults(text) {
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error('The results are not valid JSON');
	}
	const results = Array.isArray(data) ? data : data?.results;
	if (!Array.isArray(results) || results.length === 0) {
		throw new Error('The results must be a non-empty array (or an object with a "results" array)');
	}
	results.forEach((r, i) => {
		const at = `results[${i}]`;
		if (typeof r?.automationKey !== 'string' || !r.automationKey.trim())
			throw new Error(`${at}.automationKey must be a non-empty string`);
		if (!STATUSES.has(r.status))
			throw new Error(
				`${at}.status must be one of PASS, FAIL, SKIP (got ${JSON.stringify(r.status)})`
			);
	});
	return results;
}

/** @param {Options} options @param {Result[]} results */
export function buildRequest(options, results) {
	// Keep a path prefix (a reverse proxy under /testmini) instead of replacing it.
	const address = String(options.url);
	const base = new URL(address.endsWith('/') ? address : `${address}/`);
	/** @type {{ results: Result[], runName?: string, environment?: string, runId?: number }} */
	const body = { results };
	if (options.name) body.runName = options.name;
	if (options.environment) body.environment = options.environment;
	if (options.run) body.runId = Number(options.run);
	return {
		url: new URL('api/automation/results', base).toString(),
		init: {
			method: 'POST',
			headers: { Authorization: `Bearer ${options.key}`, 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		}
	};
}

/**
 * @param {{ runId: number, matched: number, unmatched?: string[], notInRun?: string[] }} response
 * @param {boolean} [strict]
 * @returns {{ lines: string[], exitCode: number }}
 */
export function summarize(response, strict) {
	const unmatched = Array.isArray(response.unmatched) ? response.unmatched : [];
	const lines = [
		`Run ${response.runId}: ${response.matched} matched, ${unmatched.length} unmatched${
			response.notInRun ? `, ${response.notInRun.length} not in the run` : ''
		}`
	];
	for (const key of unmatched) lines.push(`  no test case for automation key: ${key}`);
	// Only when recording into an existing run: the case exists but the run does not contain it.
	const notInRun = Array.isArray(response.notInRun) ? response.notInRun : [];
	for (const key of notInRun) lines.push(`  test case is not in the run: ${key}`);
	return { lines, exitCode: strict && unmatched.length + notInRun.length > 0 ? 2 : 0 };
}

/** The server refuses a request body over 1 MiB (docs/API.md), so the CLI checks before sending. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** @param {number} status @param {string} text */
export function describeFailure(status, text) {
	let detail = text.slice(0, 300);
	try {
		const parsed = JSON.parse(text);
		detail = parsed.message ?? parsed.error ?? detail;
	} catch {
		// not JSON: keep the text
	}
	const hint =
		status === 401
			? ' (check the API key and that it belongs to the project)'
			: status === 413
				? ' (the request is over 1 MiB: upload the results in several smaller files)'
				: '';
	return `The server answered ${status}: ${detail}${hint}`;
}

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @param {{
 *   fetchImpl?: (url: string, init: object) => Promise<{ ok: boolean, status: number, text: () => Promise<string> }>,
 *   readInput?: (source: string | number, encoding: 'utf8') => string,
 *   log?: { log: (message: string) => void, error: (message: string) => void }
 * }} [deps]
 * @returns {Promise<number>} the exit code
 */
export async function main(
	argv,
	env,
	{ fetchImpl = fetch, readInput = readFileSync, log = console } = {}
) {
	let options;
	try {
		options = parseArgs(argv, env);
	} catch (err) {
		log.error(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
		return 1;
	}
	if (options.help) {
		log.log(USAGE);
		return 0;
	}
	try {
		if (!options.file) throw new Error('--file is required');
		if (!options.url) throw new Error('The address is missing (--url or TESTMINI_URL)');
		if (!options.key) throw new Error('The API key is missing (TESTMINI_API_KEY or --key)');
		const results = parseResults(readInput(options.file === '-' ? 0 : options.file, 'utf8'));
		const { url, init } = buildRequest(options, results);
		const bytes = Buffer.byteLength(String(init.body));
		if (bytes > MAX_BODY_BYTES)
			throw new Error(
				`The request is ${(bytes / 1024 / 1024).toFixed(1)} MiB, over the server's 1 MiB limit. ` +
					`Split the results (${results.length} entries) into several files and upload each.`
			);
		const response = await fetchImpl(url, init);
		const text = await response.text();
		if (!response.ok) throw new Error(describeFailure(response.status, text));
		const { lines, exitCode } = summarize(JSON.parse(text), options.strict);
		log.log(lines.join('\n'));
		return exitCode;
	} catch (err) {
		// The server's message is printed as it came: hide the key if it was echoed back.
		const message = err instanceof Error ? err.message : String(err);
		log.error(options.key ? message.split(options.key).join('***') : message);
		return 1;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await main(process.argv.slice(2), process.env);
}
