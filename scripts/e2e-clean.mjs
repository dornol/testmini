#!/usr/bin/env node
// Removes the projects and teams that e2e runs against a development database left behind.
//
//   node scripts/e2e-clean.mjs --since 2026-11-01          what would go (changes nothing)
//   node scripts/e2e-clean.mjs --since 2026-11-01 --yes    delete it
//
// Specs create their own projects and teams and clean up only part of them, so a database that
// the e2e suite ran against for weeks holds over a thousand projects. Everything created on or
// after --since goes, so give the day the database was last in real use. Deleting a project
// cascades to its cases, runs, results and attachment rows. The database comes from DATABASE_URL
// (or .env). Never run it against a database with data you want from after that day.
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';

export const USAGE = `Usage: e2e-clean --since <YYYY-MM-DD> [--yes]

  --since <date>  delete projects and teams created on or after this day (required)
  --yes           really delete; without it only the counts are printed`;

/** @param {string[]} argv */
export function parseArgs(argv) {
	const options = { since: /** @type {string | undefined} */ (undefined), yes: false };
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--yes') options.yes = true;
		else if (argv[i] === '--since') options.since = argv[++i];
		else throw new Error(`Unknown option: ${argv[i]}`);
	}
	if (
		!options.since ||
		!/^\d{4}-\d{2}-\d{2}$/.test(options.since) ||
		Number.isNaN(Date.parse(options.since))
	)
		throw new Error('--since needs a day such as 2026-11-01');
	return /** @type {{ since: string, yes: boolean }} */ (options);
}

/** DATABASE_URL from the environment, else from a .env file. */
function databaseUrl() {
	if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
	if (existsSync('.env')) {
		const line = readFileSync('.env', 'utf8')
			.split('\n')
			.find((l) => l.startsWith('DATABASE_URL='));
		if (line) return line.slice('DATABASE_URL='.length).replace(/^["']|["']$/g, '');
	}
	throw new Error('DATABASE_URL is not set');
}

/** @param {string[]} argv */
export async function main(argv, log = console) {
	let options;
	try {
		options = parseArgs(argv);
	} catch (err) {
		log.error(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
		return 1;
	}
	const sql = postgres(databaseUrl(), { max: 1 });
	try {
		const since = new Date(options.since);
		const [{ projects }] =
			await sql`select count(*)::int as projects from project where created_at >= ${since}`;
		const [{ teams }] =
			await sql`select count(*)::int as teams from team where created_at >= ${since}`;
		const [{ kept }] =
			await sql`select count(*)::int as kept from project where created_at < ${since}`;
		log.log(
			`Created on or after ${options.since}: ${projects} projects, ${teams} teams (${kept} projects stay).`
		);
		if (!options.yes) {
			log.log('Nothing was deleted. Add --yes to delete them.');
			return 0;
		}
		await sql.begin(async (/** @type {any} */ tx) => {
			await tx`delete from project where created_at >= ${since}`;
			await tx`delete from team where created_at >= ${since}`;
		});
		log.log('Deleted.');
		return 0;
	} finally {
		await sql.end();
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await main(process.argv.slice(2));
}
