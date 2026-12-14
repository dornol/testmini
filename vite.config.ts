import adapter from '@sveltejs/adapter-node';
import { defineConfig } from 'vitest/config';

import { paraglideVitePlugin } from '@inlang/paraglide-js';
import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { visualizer } from 'rollup-plugin-visualizer';
import { paraglideDirectImports } from './scripts/vite-paraglide-direct-imports.ts';

const analyze = process.env.ANALYZE === 'true';
const dev = process.env.NODE_ENV !== 'production';
type ConnectSrc = NonNullable<
	NonNullable<NonNullable<Parameters<typeof sveltekit>[0]>['csp']>['directives']
>['connect-src'];

export default defineConfig({
	server: {
		allowedHosts: ['home-macmini'],
		hmr: {
			host: 'home-macmini'
		}
	},
	plugins: [
		tailwindcss(),
		sveltekit({
			adapter: adapter(),
			csp: {
				directives: {
					'default-src': ['self'],
					'script-src': dev ? ['self', 'unsafe-inline'] : ['self'],
					'style-src': ['self', 'unsafe-inline'],
					'img-src': ['self', 'data:', 'blob:', 'https:'],
					'font-src': ['self'],
					// A development host name is not one of the source forms the type knows about.
					'connect-src': (dev
						? ['self', 'ws://localhost:5173', 'ws://127.0.0.1:5173', 'ws://home-macmini:5173']
						: ['self']) as ConnectSrc,
					'frame-ancestors': ['none']
				}
			}
		}),
		paraglideVitePlugin({ project: './project.inlang', outdir: './src/lib/paraglide' }),
		paraglideDirectImports('./messages/ko.json'),
		analyze &&
			visualizer({
				filename: 'build/stats.html',
				open: true,
				gzipSize: true,
				brotliSize: true,
				template: 'treemap'
			})
	],
	test: {
		expect: { requireAssertions: true },
		coverage: {
			provider: 'v8',
			reporter: ['text', 'text-summary', 'html', 'json-summary'],
			reportsDirectory: 'coverage',
			include: ['src/lib/**/*.ts', 'src/hooks*.ts'],
			exclude: [
				'src/**/*.{test,spec}.{ts,js}',
				'src/**/*.svelte.{test,spec}.{ts,js}',
				'src/lib/paraglide/**',
				'src/lib/server/db/schema.ts',
				'src/lib/server/db/auth.schema.ts',
				'src/lib/components/**',
				'src/lib/server/test-helpers/**',
				'src/app.d.ts'
			],
			thresholds: {
				statements: 70,
				branches: 65,
				functions: 70,
				lines: 70
			}
		},
		projects: [
			{
				extends: './vite.config.ts',
				resolve: {
					conditions: ['browser']
				},
				test: {
					name: 'client',
					environment: 'jsdom',
					setupFiles: ['src/lib/components/__tests__/setup.ts'],
					include: ['src/**/__tests__/*.svelte.{test,spec}.{js,ts}'],
					exclude: ['src/lib/server/**']
				}
			},

			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
