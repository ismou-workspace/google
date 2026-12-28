import { HTTPException } from 'hono/http-exception';
import type { GoogleConnectionChanges } from './google-connection.changes';
import type { GoogleConnectionRepository } from './google-connection.repository';
import type { GoogleOAuthClient } from './google-oauth.client';
import { missingServices } from './google-scopes';
import { GOOGLE_SERVICES, type GoogleService } from './google-services';

/** A link to Google is completed within this delay, or started again. */
export const GOOGLE_LINK_TTL_MS = 10 * 60 * 1000;
/** An access token is refreshed slightly before it expires. */
const REFRESH_MARGIN_MS = 60 * 1000;

/** Whether an account linked its Google account, and what the link brings. */
export interface GoogleConnection {
  /** The bridge has a client at Google: without one, nothing can be linked. */
  configured: boolean;
  /** The Google account linked, if any. */
  googleEmail: string | null;
  connectedAt: Date | null;
  /** What Google didn't grant the link: linking again asks for it. Empty without a link. */
  missingServices: GoogleService[];
  /** Which services the account keeps on. All on without a link. */
  services: Record<GoogleService, boolean>;
}

export interface GoogleConnectionServiceOptions {
  connections: GoogleConnectionRepository;
  /** The client at Google in use now; `undefined` until an administrator sets one. */
  oauth: () => GoogleOAuthClient | undefined;
  /** Reports a link made, changed or dropped (live updates). */
  changes: GoogleConnectionChanges;
}

/** Marks the refusal of a link started too long ago, or for another account or browser. */
const LINK_EXPIRED = Symbol('link expired');

/** Whether a link failed because it was no longer the one under way. */
export const isLinkExpired = (error: unknown) =>
  error instanceof HTTPException && error.cause === LINK_EXPIRED;

const notConfigured = () =>
  new HTTPException(409, { message: 'Google isn’t set up on your server: ask an administrator.' });

/** The Google account each platform account linked, and Google's tokens for it. */
export function createGoogleConnectionService({
  connections,
  oauth: currentOAuth,
  changes,
}: GoogleConnectionServiceOptions) {
  /** One refresh per account at a time. */
  const pendingRefreshes = new Map<string, Promise<string | undefined>>();

  async function refresh(accountId: string, refreshToken: string): Promise<string | undefined> {
    const tokens = await currentOAuth()?.refresh(refreshToken);
    if (!tokens) {
      // Google no longer lets the bridge in: the link is over (unless linked again meanwhile).
      if (connections.deleteByRefreshToken(accountId, refreshToken)) {
        changes.linkChanged(accountId);
      }
      return undefined;
    }
    connections.updateTokens(accountId, refreshToken, tokens);
    return tokens.accessToken;
  }

  return {
    status(accountId: string): GoogleConnection {
      const connection = connections.find(accountId);
      return {
        configured: currentOAuth() !== undefined,
        googleEmail: connection?.googleEmail ?? null,
        connectedAt: connection?.connectedAt ?? null,
        missingServices: connection ? missingServices(connection.scope) : [],
        services: Object.fromEntries(
          GOOGLE_SERVICES.map((service) => [
            service,
            !connection?.disabledServices.includes(service),
          ]),
        ) as Record<GoogleService, boolean>,
      };
    },

    /** Turns a service of the account's link on or off: a 409 without a link. */
    setServiceEnabled(accountId: string, service: GoogleService, enabled: boolean) {
      if (!connections.setServiceEnabled(accountId, service, enabled)) {
        throw new HTTPException(409, { message: 'Link a Google account first.' });
      }
      changes.linkChanged(accountId, [service]);
    },

    /**
     * Whether the account's link brings the service now: linked, the service on, and granted by
     * Google.
     */
    serviceActive(accountId: string, service: GoogleService): boolean {
      const connection = connections.find(accountId);
      return (
        connection !== undefined &&
        !connection.disabledServices.includes(service) &&
        !missingServices(connection.scope).includes(service)
      );
    },

    /** Whether the account turned the service off (linked or not, it is on otherwise). */
    serviceTurnedOff(accountId: string, service: GoogleService): boolean {
      return connections.find(accountId)?.disabledServices.includes(service) ?? false;
    },

    /** Where the browser goes to link a Google account, and the state that binds it. */
    async startLink(accountId: string) {
      const oauth = currentOAuth();
      if (!oauth) throw notConfigured();
      const { url, state, codeVerifier } = await oauth.startAuthorization();
      connections.createAttempt({
        state,
        codeVerifier,
        accountId,
        expiresAt: new Date(Date.now() + GOOGLE_LINK_TTL_MS),
      });
      return { url, state };
    },

    /** Google's answer, for the account that started the link in this browser. */
    async finishLink(accountId: string, browserState: string | undefined, callbackUrl: URL) {
      const oauth = currentOAuth();
      if (!oauth) throw notConfigured();
      const attempt = browserState ? connections.consumeAttempt(browserState) : undefined;
      if (
        !attempt ||
        attempt.accountId !== accountId ||
        attempt.expiresAt.getTime() <= Date.now()
      ) {
        throw new HTTPException(400, {
          message: 'Unknown or expired link to Google.',
          cause: LINK_EXPIRED,
        });
      }
      const { googleEmail, ...tokens } = await oauth.completeAuthorization(callbackUrl, attempt);
      // Linked again, the old link's tokens are never revoked: Google revokes a whole grant at
      // once, the new link's tokens with it (same Google account, same client). Unused, they
      // simply lapse.
      connections.replace({ accountId, googleEmail, ...tokens, connectedAt: new Date() });
      changes.linkChanged(accountId);
    },

    /** Forgets the account's Google account, and lets Google forget the bridge. */
    async disconnect(accountId: string) {
      const connection = connections.find(accountId);
      if (!connection) return;
      connections.delete(accountId);
      changes.linkChanged(accountId);
      await currentOAuth()?.revoke(connection.refreshToken);
    },

    /**
     * A valid access token to Google for the account; `undefined` when it linked none (or Google
     * revoked it). `refused`: Google refused that one before its expiry, get another.
     */
    async accessToken(accountId: string, refused?: string): Promise<string | undefined> {
      const connection = connections.find(accountId);
      if (!connection) return undefined;
      const fresh = connection.accessTokenExpiresAt.getTime() - REFRESH_MARGIN_MS > Date.now();
      if (fresh && connection.accessToken !== refused) return connection.accessToken;
      let pending = pendingRefreshes.get(accountId);
      if (!pending) {
        pending = refresh(accountId, connection.refreshToken).finally(() =>
          pendingRefreshes.delete(accountId),
        );
        pendingRefreshes.set(accountId, pending);
      }
      return pending;
    },
  };
}

export type GoogleConnectionService = ReturnType<typeof createGoogleConnectionService>;
