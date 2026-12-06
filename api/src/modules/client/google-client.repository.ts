import type { SecretBox } from '@ismou-workspace/server-kit';
import { eq } from 'drizzle-orm';
import type { GoogleDatabase } from '../../database/google-database';
import { googleClient } from './google-client.entity';

const GOOGLE_CLIENT_ROW = 'google';

/** The bridge's OAuth client at Google, as stored. */
export interface GoogleClientRecord {
  clientId: string;
  clientSecret: string;
  updatedBy: string;
  updatedAt: Date;
}

/** The bridge's OAuth client: its secret sealed in the database, opened as it is read. */
export function createGoogleClientRepository(database: GoogleDatabase, secrets: SecretBox) {
  const row = () =>
    database.select().from(googleClient).where(eq(googleClient.id, GOOGLE_CLIENT_ROW)).get();

  return {
    /** The client; none when it isn't set, or when the bridge's key can't open its secret. */
    find(): GoogleClientRecord | undefined {
      const found = row();
      const clientSecret = found && secrets.open(found.clientSecret);
      return found && clientSecret !== undefined
        ? {
            clientId: found.clientId,
            clientSecret,
            updatedBy: found.updatedBy,
            updatedAt: found.updatedAt,
          }
        : undefined;
    },

    replace(record: GoogleClientRecord): void {
      const values = { ...record, clientSecret: secrets.seal(record.clientSecret) };
      database
        .insert(googleClient)
        .values({ id: GOOGLE_CLIENT_ROW, ...values })
        .onConflictDoUpdate({ target: googleClient.id, set: values })
        .run();
    },

    delete(): void {
      database.delete(googleClient).where(eq(googleClient.id, GOOGLE_CLIENT_ROW)).run();
    },

    /** Seals the secret earlier versions kept in the clear: once, at the start. */
    sealCleartext(): void {
      const found = row();
      if (!found || secrets.isSealed(found.clientSecret)) return;
      database
        .update(googleClient)
        .set({ clientSecret: secrets.seal(found.clientSecret) })
        .where(eq(googleClient.id, GOOGLE_CLIENT_ROW))
        .run();
    },
  };
}

export type GoogleClientRepository = ReturnType<typeof createGoogleClientRepository>;
