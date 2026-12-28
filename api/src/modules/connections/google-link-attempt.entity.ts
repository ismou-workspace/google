import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** A link to Google under way: consumed once by Google's redirect. */
export const googleLinkAttempts = sqliteTable('google_link_attempts', {
  state: text().primaryKey(),
  codeVerifier: text().notNull(),
  accountId: text().notNull(),
  expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
});
