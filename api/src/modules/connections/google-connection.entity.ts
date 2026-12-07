import type { GoogleService } from '@ismou-workspace/google-contracts';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * The Google account each platform account linked: the bridge reads and changes its contacts
 * and calendar with these tokens, on that account's behalf. Nothing of Google's data is kept.
 */
export const googleConnections = sqliteTable('google_connections', {
  /** The platform account (the core's id). */
  accountId: text().primaryKey(),
  googleEmail: text().notNull(),
  /** Sealed (`SecretBox`), as the access token: never in the clear. */
  refreshToken: text().notNull(),
  accessToken: text().notNull(),
  accessTokenExpiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
  connectedAt: integer({ mode: 'timestamp_ms' }).notNull(),
  /** What Google granted the link (space-separated scopes), as it last said. */
  scope: text().notNull(),
  /**
   * The services the account turned off: they show nowhere. Kept as those off, so a service the
   * bridge starts providing is on.
   */
  disabledServices: text({ mode: 'json' }).$type<GoogleService[]>().notNull().default([]),
});
