import type { GoogleClientInput, GoogleClientSettings } from '@ismou-workspace/google-contracts';
import { HTTPException } from 'hono/http-exception';
import type { GoogleConnectionChanges } from '../connections/google-connection.changes';
import type { GoogleConnectionRepository } from '../connections/google-connection.repository';
import {
  createGoogleOAuthClient,
  type GoogleOAuthClient,
} from '../connections/google-oauth.client';
import type { GoogleClientRecord, GoogleClientRepository } from './google-client.repository';

/** How many last characters of the secret administrators see, to recognize it. */
const SECRET_HINT_LENGTH = 4;

export interface GoogleClientServiceOptions {
  clients: GoogleClientRepository;
  /** The links to Google: they belong to the client they were made with. */
  connections: Pick<GoogleConnectionRepository, 'deleteAll'>;
  /** Reports the links dropped with the client (live updates). */
  changes: GoogleConnectionChanges;
  /** Where Google sends the browser back (`GOOGLE_API_PATHS.callback` of the bridge). */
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

  /** Ends every link to Google, and tells each account whose link it was. */
  function dropLinks() {
    for (const accountId of connections.deleteAll()) changes.linkChanged(accountId);
  }

  function settings(): GoogleClientSettings {
    const record = clients.find();
    return {
      configured: record !== undefined,
      clientId: record?.clientId ?? null,
      clientSecretHint: record ? record.clientSecret.slice(-SECRET_HINT_LENGTH) : null,
      redirectUri,
      updatedAt: record?.updatedAt.toISOString() ?? null,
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
      if (previous && previous.clientId !== input.clientId) dropLinks();
      clients.replace({ clientId: input.clientId, clientSecret, updatedBy, updatedAt: new Date() });
      return settings();
    },

    /** Forgets the client, and with it every link to Google. */
    clear() {
      clients.delete();
      dropLinks();
    },
  };
}

export type GoogleClientService = ReturnType<typeof createGoogleClientService>;
