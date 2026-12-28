import { HTTPException } from 'hono/http-exception';
import {
  authorizationCodeGrant,
  buildAuthorizationUrl,
  ClientSecretPost,
  type Configuration,
  calculatePKCECodeChallenge,
  customFetch,
  discovery,
  ResponseBodyError,
  randomPKCECodeVerifier,
  randomState,
  refreshTokenGrant,
  tokenRevocation,
} from 'openid-client';
import { googleUnreachable, isUnreachable } from './google-api.gateway';
import { GOOGLE_SCOPE } from './google-scopes';

const GOOGLE_ISSUER = new URL('https://accounts.google.com');

/** The bridge's OAuth client at Google ("Web application", Google Cloud console). */
export interface GoogleClientCredentials {
  clientId: string;
  clientSecret: string;
}

/** Google's tokens for one Google account. */
export interface GoogleTokens {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  /**
   * What Google granted (space-separated): what the bridge asked for, unless the account left
   * some out. A refresh that doesn't say keeps what the link had.
   */
  scope?: string;
}

export interface GoogleOAuthClientOptions {
  credentials: GoogleClientCredentials;
  /** Where Google sends the browser back (`GOOGLE_PATHS.callback` of the bridge). */
  redirectUri: string;
  /** Outbound HTTP to Google. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

/** The bridge as an OAuth client of Google (`openid-client`): authorization code with PKCE. */
export function createGoogleOAuthClient({
  credentials,
  redirectUri,
  fetch,
}: GoogleOAuthClientOptions) {
  let cached: Promise<Configuration> | undefined;

  function configuration(): Promise<Configuration> {
    if (!cached) {
      const pending = discovery(
        GOOGLE_ISSUER,
        credentials.clientId,
        undefined,
        ClientSecretPost(credentials.clientSecret),
        fetch ? { [customFetch]: fetch } : undefined,
      );
      pending.catch(() => {
        if (cached === pending) cached = undefined;
      });
      cached = pending;
    }
    return cached.catch((error: unknown) => {
      throw googleUnreachable(error);
    });
  }

  const expiresAt = (seconds: number | undefined) => new Date(Date.now() + (seconds ?? 0) * 1000);

  return {
    /** Where the browser goes to let the bridge in; `state` binds the answer to the browser. */
    async startAuthorization() {
      const state = randomState();
      const codeVerifier = randomPKCECodeVerifier();
      const url = buildAuthorizationUrl(await configuration(), {
        redirect_uri: redirectUri,
        scope: GOOGLE_SCOPE,
        state,
        code_challenge: await calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: 'S256',
        // A refresh token, every time: the bridge acts while nobody is at Google.
        access_type: 'offline',
        prompt: 'consent',
      });
      return { url: url.href, state, codeVerifier };
    },

    /** The tokens and the Google account, from Google's redirect. */
    async completeAuthorization(
      callbackUrl: URL,
      { state, codeVerifier }: { state: string; codeVerifier: string },
    ): Promise<Required<GoogleTokens> & { googleEmail: string }> {
      const tokens = await authorizationCodeGrant(await configuration(), callbackUrl, {
        expectedState: state,
        pkceCodeVerifier: codeVerifier,
        idTokenExpected: true,
      }).catch((error: unknown) => {
        if (isUnreachable(error)) throw googleUnreachable(error);
        const reason = error instanceof Error ? error.message : 'unknown error';
        throw new HTTPException(400, { message: `Google refused: ${reason}.` });
      });
      const email = tokens.claims()?.email;
      if (!tokens.refresh_token || typeof email !== 'string') {
        throw new HTTPException(502, { message: 'Google did not grant offline access.' });
      }
      return {
        accessToken: tokens.access_token,
        accessTokenExpiresAt: expiresAt(tokens.expiresIn()),
        refreshToken: tokens.refresh_token,
        scope: tokens.scope ?? GOOGLE_SCOPE,
        googleEmail: email,
      };
    },

    /** New tokens; `undefined` when Google no longer accepts the refresh token (access revoked). */
    async refresh(refreshToken: string): Promise<GoogleTokens | undefined> {
      try {
        const tokens = await refreshTokenGrant(await configuration(), refreshToken);
        return {
          accessToken: tokens.access_token,
          accessTokenExpiresAt: expiresAt(tokens.expiresIn()),
          refreshToken: tokens.refresh_token ?? refreshToken,
          ...(tokens.scope && { scope: tokens.scope }),
        };
      } catch (error) {
        // Only `invalid_grant` says the refresh token is over (revoked, expired): anything else
        // (a wrong client secret, Google failing for a while) leaves the link as it is.
        if (error instanceof ResponseBodyError) {
          if (error.error === 'invalid_grant') return undefined;
          throw new HTTPException(502, {
            message: `Google refused to renew access: ${error.error_description ?? error.error}.`,
          });
        }
        if (error instanceof HTTPException) throw error;
        throw googleUnreachable(error);
      }
    },

    /** Lets Google forget the bridge's access. Best effort: the link goes anyway. */
    async revoke(refreshToken: string): Promise<void> {
      try {
        await tokenRevocation(await configuration(), refreshToken);
      } catch {
        // Google out of reach, or the token already gone: the link is forgotten all the same.
      }
    },
  };
}

export type GoogleOAuthClient = ReturnType<typeof createGoogleOAuthClient>;
