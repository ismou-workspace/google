import { resolve } from 'node:path';
import {
  appUrlVariable,
  originVariable,
  parseEnvironment,
  portVariable,
  secretKeyVariable,
  webRootVariable,
} from '@ismou-workspace/server-kit';
import { z } from 'zod';

// Defaults are relative to this module, which resolves identically from `src/` and bundled `dist/`.
const GoogleEnvironmentSchema = z.object({
  PORT: portVariable(4400),
  /** Public URL of the app, as enrolled by the core: an origin, maybe with a base path. */
  PUBLIC_URL: appUrlVariable(),
  /** Origin of the core this app trusts. */
  CORE_URL: originVariable(),
  /** Where this server reaches the core directly (the core runs it, on the loopback interface). */
  CORE_INTERNAL_URL: originVariable().optional(),
  DATABASE_PATH: z.string().min(1).default('./data/google.db'),
  /** The key sealing the OAuth client's secret and the links' tokens; by default, a file beside the database. */
  SECRET_KEY: secretKeyVariable(),
  WEB_ROOT: webRootVariable(resolve(import.meta.dirname, '../../web/dist')),
  MIGRATIONS_FOLDER: z
    .string()
    .min(1)
    .default(resolve(import.meta.dirname, '../drizzle')),
});

export function loadGoogleConfig(environment = process.env) {
  const variables = parseEnvironment(GoogleEnvironmentSchema, environment);
  return {
    port: variables.PORT,
    publicUrl: variables.PUBLIC_URL,
    coreUrl: variables.CORE_URL,
    coreInternalUrl: variables.CORE_INTERNAL_URL,
    databasePath: variables.DATABASE_PATH,
    secretKey: variables.SECRET_KEY,
    webRoot: variables.WEB_ROOT,
    migrationsFolder: variables.MIGRATIONS_FOLDER,
  };
}

export type GoogleConfig = ReturnType<typeof loadGoogleConfig>;
