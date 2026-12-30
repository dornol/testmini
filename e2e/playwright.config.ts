import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:5173';
const port = Number(new URL(baseURL).port || 5173);
// `build` runs the suite against the output of `pnpm build`, as CI does. Some transforms only
// happen there (see scripts/vite-paraglide-direct-imports.ts), so the dev server cannot catch
// their bugs. The default is the dev server, which needs no build while writing tests.
const useBuild = process.env.E2E_SERVER === 'build';
// .env is only a local convenience; variables that are already set take precedence over it.
const serverCommand = useBuild
	? `PORT=${port} node --import ./e2e/support/sso-preload.mjs --env-file-if-exists=.env build/index.js`
	: 'pnpm dev';

export default defineConfig({
	testDir: './tests',
	fullyParallel: false,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	workers: 1,
	// The JSON report goes into the same folder the CI uploads, so the time each spec took can be read
	// back later: scripts/e2e-shards.mjs --update turns it into config/e2e-durations.json.
	reporter: [['html'], ['json', { outputFile: '../playwright-report/results.json' }]],
	// Keep one reviewed baseline per scenario. The ratio tolerance in each test
	// absorbs minor font rasterization differences across developer and CI hosts.
	snapshotPathTemplate: '{testDir}/{testFilePath}-snapshots/{arg}{ext}',
	use: {
		baseURL,
		// A browser sends Origin on every change request, and SvelteKit 3 turns away one with neither
		// Origin nor Content-Type (a body-less DELETE in a test's cleanup, for example). A request that
		// sets its own origin, such as one posing as another site, still wins over this default.
		extraHTTPHeaders: { origin: new URL(baseURL).origin },
		// The trace of an attempt that failed, even when its retry passes: a flaky test is otherwise
		// seen only as one line in the log.
		trace: 'retain-on-failure'
	},
	projects: [
		{
			name: 'chromium',
			use: { ...devices['Desktop Chrome'] }
		}
	],
	globalSetup: './global-setup.ts',
	webServer: {
		// Better Auth validates the request origin against ORIGIN. Override a
		// developer's local .env value so the isolated E2E server always matches
		// Playwright's configured base URL (including custom CI URLs).
		// RATE_LIMIT_MULTIPLIER: one browser session shares a single IP, so the suite would
		// otherwise exceed the per-minute API limits and fail with 429 at random.
		command: `ORIGIN=${baseURL} RATE_LIMIT_MULTIPLIER=20 ${serverCommand}`,
		port,
		// Never attach to a server that is already running when testing the build: it could be a
		// dev server or an older build.
		reuseExistingServer: !process.env.CI && !useBuild,
		cwd: '..'
	}
});
