import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { GoogleConnectionChanges } from '../connections/google-connection.changes';
import type { GoogleConnectionRepository } from '../connections/google-connection.repository';
import {
  createGoogleOAuthClient,
  type GoogleOAuthClient,
} from '../connections/google-oauth.client';
import type { GoogleClientRecord, GoogleClientRepository } from './google-client.repository';

/** How many last characters of the secret administrators see, to recognize it. */
const SECRET_HINT_LENGTH = 4;

/**
 * The client to use (a "Web application" of the Google Cloud console); without a secret, the one
 * already saved is kept.
 */
export const GoogleClientInputSchema = z.object({
  clientId: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._-]+$/),
  clientSecret: z.string().trim().min(8).max(200).optional(),
});
export type GoogleClientInput = z.infer<typeof GoogleClientInputSchema>;

/** The client as administrators see it: of its secret, only the last characters. */
export interface GoogleClientSettings {
  configured: boolean;
  clientId: string | null;
  clientSecretHint: string | null;
  /** What to register at Google as the client's redirect URI. */
  redirectUri: string;
}

export interface GoogleClientServiceOptions {
  clients: GoogleClientRepository;
  /** The links to Google: they belong to the client they were made with. */
  connections: Pick<GoogleConnectionRepository, 'deleteAll'>;
  /** Reports the client changing, and the links dropped with it (live updates). */
  changes: GoogleConnectionChanges;
  /** Where Google sends the browser back (`GOOGLE_PATHS.callback` of the bridge). */
  redirectUri: string;
  /** Outbound HTTP to Google. */
  fetch?: typeof globalThis.fetch;
}

/**
 * The bridge's OAuth client at Google, set by administrators of the platform's apps: none at
 * first. The OAuth client in use follows what is stored.
 */
export function createGoogleClientService({
  clients,
  connections,
  changes,
  redirectUri,
  fetch,
}: GoogleClientServiceOptions) {
  let current: { record: GoogleClientRecord; oauth: GoogleOAuthClient } | undefined;

  function oauth(): GoogleOAuthClient | undefined {
    const record = clients.find();
    if (!record) {
      current = undefined;
      return undefined;
    }
    const same =
      current &&
      current.record.clientId === record.clientId &&
      current.record.clientSecret === record.clientSecret;
    if (!same) {
      current = {
        record,
        oauth: createGoogleOAuthClient({
          credentials: { clientId: record.clientId, clientSecret: record.clientSecret },
          redirectUri,
          fetch,
        }),
      };
    }
    return current?.oauth;
  }

  function settings(): GoogleClientSettings {
    const record = clients.find();
    return {
      configured: record !== undefined,
      clientId: record?.clientId ?? null,
      clientSecretHint: record ? record.clientSecret.slice(-SECRET_HINT_LENGTH) : null,
      redirectUri,
    };
  }

  return {
    /** The OAuth client to use now; `undefined` until an administrator set one. */
    oauth,

    settings,

    /**
     * Sets the client. Without a secret, the saved one stays (only the ID changes, which is rare).
     * Another client ID ends every link to Google: links belong to the client that made them.
     */
    update(input: GoogleClientInput, updatedBy: string): GoogleClientSettings {
      const previous = clients.find();
      const clientSecret = input.clientSecret ?? previous?.clientSecret;
      if (!clientSecret) {
        throw new HTTPException(400, { message: 'Give the client secret too.' });
      }
      const dropped =
        previous && previous.clientId !== input.clientId ? connections.deleteAll() : [];
      clients.replace({ clientId: input.clientId, clientSecret, updatedBy, updatedAt: new Date() });
      for (const accountId of dropped) changes.linkChanged(accountId);
      return settings();
    },

    /** Forgets the client, and with it every link to Google. */
    clear() {
      clients.delete();
      for (const accountId of connections.deleteAll()) changes.linkChanged(accountId);
    },
  };
}

export type GoogleClientService = ReturnType<typeof createGoogleClientService>;
