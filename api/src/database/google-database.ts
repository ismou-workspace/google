import { type Database, openDatabase } from '@ismou-workspace/server-kit';
import type { GoogleConfig } from '../google.config';
import * as schema from './schema';

export type GoogleDatabase = Database<typeof schema>;

/** Opens the Google Bridge's database and applies pending migrations. */
export function openGoogleDatabase(
  config: Pick<GoogleConfig, 'databasePath' | 'migrationsFolder'>,
) {
  return openDatabase({
    path: config.databasePath,
    schema,
    migrationsFolder: config.migrationsFolder,
  });
}
