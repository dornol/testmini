import { defineEnvVars } from '@sveltejs/kit/env';

// Every variable here is a plain optional string: a missing one is `undefined`, and the code that
// needs it says so (the database module throws without DATABASE_URL, production seeding refuses a
// weak ADMIN_PASSWORD). Adding a variable the app reads means adding it here too; tests replace the
// module with `envModule` from #lib/server/test-helpers/env-mock.ts.
export const variables = defineEnvVars({
	ORIGIN: { schema: (input) => input },
	BETTER_AUTH_SECRET: { schema: (input) => input },
	SMTP_HOST: { schema: (input) => input },
	SMTP_USER: { schema: (input) => input },
	SMTP_PASS: { schema: (input) => input },
	SMTP_PORT: { schema: (input) => input },
	SMTP_FROM: { schema: (input) => input },
	REDIS_URL: { schema: (input) => input },
	S3_BUCKET: { schema: (input) => input },
	S3_ENDPOINT: { schema: (input) => input },
	S3_ACCESS_KEY_ID: { schema: (input) => input },
	S3_SECRET_ACCESS_KEY: { schema: (input) => input },
	S3_REGION: { schema: (input) => input },
	DATABASE_URL: { schema: (input) => input },
	DB_POOL_MAX: { schema: (input) => input },
	DB_IDLE_TIMEOUT: { schema: (input) => input },
	DB_CONNECT_TIMEOUT: { schema: (input) => input },
	ADMIN_EMAIL: { schema: (input) => input },
	ADMIN_PASSWORD: { schema: (input) => input },
	ADMIN_NAME: { schema: (input) => input }
});
