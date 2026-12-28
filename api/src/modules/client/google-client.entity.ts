import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * The bridge's OAuth client at Google, as an administrator set it: one row at most. The secret
 * never leaves the server (administrators see its last characters only).
 */
export const googleClient = sqliteTable('google_client', {
  /** Always `GOOGLE_CLIENT_ROW`: there is one client. */
  id: text().primaryKey(),
  clientId: text().notNull(),
  /** Sealed (`SecretBox`): never in the clear. */
  clientSecret: text().notNull(),
  /** The administrator who set it last (the core's account id). */
  updatedBy: text().notNull(),
  updatedAt: integer({ mode: 'timestamp_ms' }).notNull(),
});
