import { HTTPException } from 'hono/http-exception';
import type { GoogleConnectionService } from './google-connection.service';

/** Google answers within this delay, or the request fails. */
const GOOGLE_REQUEST_TIMEOUT_MS = 15_000;

export interface GoogleApiGatewayOptions {
  connectionService: Pick<GoogleConnectionService, 'accessToken'>;
  /** Outbound HTTP to Google. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

/** What Google says when it refuses (its APIs' error body). */
interface GoogleErrorBody {
  error?: {
    message?: string;
    errors?: { reason?: string }[];
    details?: { reason?: string }[];
  };
}

/** Marks the 409 of a link made before the bridge asked Google for what it now needs. */
const MISSING_SCOPE = Symbol('missing scope');

/**
 * The linked Google account never let the bridge in where it now asks (it was linked before the
 * bridge reached Google Drive): linking it again does.
 */
const missingScope = () =>
  new HTTPException(409, {
    message:
      'Link your Google account again in the Google Bridge: it needs your leave to reach this.',
    cause: MISSING_SCOPE,
  });

/** Whether Google refused for want of a scope the link never granted. */
export function isMissingScope(error: unknown): boolean {
  return error instanceof HTTPException && error.cause === MISSING_SCOPE;
}

/** Google's refusal for a token lacking a scope (its two ways of telling it). */
function lacksScope(body: GoogleErrorBody): boolean {
  const reasons = [...(body.error?.errors ?? []), ...(body.error?.details ?? [])].map(
    ({ reason }) => reason,
  );
  return (
    reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') ||
    /insufficient authentication scopes/i.test(body.error?.message ?? '')
  );
}

/** Why a request never got an answer, in words: the deepest cause (Node wraps them). */
function reasonOf(error: unknown): string | undefined {
  if (error instanceof Error && error.name === 'TimeoutError') return 'no answer in time';
  if (!(error instanceof Error)) return undefined;
  const deeper =
    reasonOf(error.cause) ??
    (error instanceof AggregateError ? reasonOf(error.errors[0]) : undefined);
  if (deeper) return deeper;
  const { code } = error as { code?: unknown };
  return error.message || (typeof code === 'string' ? code : undefined);
}

/** Whether a request never got an answer, as `fetch` and openid-client report it. */
export function isUnreachable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code } = error as { code?: unknown };
  return (
    error.name === 'TimeoutError' ||
    code === 'OAUTH_TIMEOUT' ||
    (error instanceof TypeError && (error.message === 'fetch failed' || error.cause !== undefined))
  );
}

/**
 * Google out of reach (no network, a proxy in the way, a timeout): a 502 that says so. Behind a
 * proxy, Node reaches Google with `NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY`.
 */
export function googleUnreachable(error: unknown): HTTPException {
  const reason = (reasonOf(error) ?? 'unknown error').replace(/\.$/, '');
  return new HTTPException(502, { message: `Google can't be reached: ${reason}.` });
}

/** The account linked no Google account: there is nothing to write to. */
export const notLinked = () =>
  new HTTPException(409, { message: 'Link a Google account in the Google Bridge first.' });

/** What `pending` answers, or `undefined` when there is no such thing (a 404). */
export async function unlessNotFound<Value>(pending: Promise<Value>): Promise<Value | undefined> {
  try {
    return await pending;
  } catch (error) {
    if (error instanceof HTTPException && error.status === 404) return undefined;
    throw error;
  }
}

/**
 * Google's APIs, on behalf of a platform account, with its linked Google account's token: a
 * token Google refuses is renewed once. Google's refusals become the platform's errors.
 */
export function createGoogleApiGateway({
  connectionService,
  fetch = globalThis.fetch,
}: GoogleApiGatewayOptions) {
  /**
   * A body given as a string is JSON unless told otherwise; Google answers JSON unless the
   * caller accepts something else (a file's bytes). `init.headers` is a plain object.
   */
  async function send(url: string, token: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        headers: {
          accept: 'application/json',
          ...(typeof init.body === 'string' && { 'content-type': 'application/json' }),
          ...(init.headers as Record<string, string> | undefined),
          authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw googleUnreachable(error);
    }
  }

  /** Google's answer, when it accepted; `undefined` when the account linked no Google account. */
  async function respond(
    accountId: string,
    url: string,
    init: RequestInit = {},
  ): Promise<Response | undefined> {
    const token = await connectionService.accessToken(accountId);
    if (!token) return undefined;
    let response = await send(url, token, init);
    if (response.status === 401) {
      const renewed = await connectionService.accessToken(accountId, token);
      if (!renewed) return undefined;
      response = await send(url, renewed, init);
    }
    if (!response.ok) {
      const { status } = response;
      const body = (await response.json().catch(() => ({}))) as GoogleErrorBody;
      const message = body.error?.message ?? `Google refused (${status}).`;
      if (status === 404 || status === 410) {
        throw new HTTPException(404, { message: 'Not found at Google.' });
      }
      if (status === 403 && lacksScope(body)) throw missingScope();
      // A changed version (an etag that no longer matches): someone changed it meanwhile.
      if (status === 412) throw new HTTPException(409, { message });
      // Google's refusals of the request go on as they are; anything else is Google failing.
      if (status === 400 || status === 403 || status === 409) {
        throw new HTTPException(status, { message });
      }
      throw new HTTPException(502, { message });
    }
    return response;
  }

  async function request<Body>(
    accountId: string,
    url: string,
    init: RequestInit = {},
  ): Promise<{ body: Body } | undefined> {
    const response = await respond(accountId, url, init);
    if (!response) return undefined;
    const text = await response.text();
    return { body: (text ? JSON.parse(text) : undefined) as Body };
  }

  return {
    /**
     * Sends the request; `undefined` when the account linked no Google account. Answers with
     * Google's JSON (`undefined` for an empty answer).
     */
    request,

    /** Sends a request that needs a linked Google account (a write): a 409 without one. */
    async requestLinked<Body>(accountId: string, url: string, init: RequestInit = {}) {
      const answer = await request<Body>(accountId, url, init);
      if (!answer) throw notLinked();
      return answer.body;
    },

    /**
     * Sends a request that needs a linked Google account, and answers Google's response as it
     * is (a file's bytes, an upload's location): a 409 without one.
     */
    async respondLinked(accountId: string, url: string, init: RequestInit = {}) {
      const response = await respond(accountId, url, init);
      if (!response) throw notLinked();
      return response;
    },
  };
}

export type GoogleApiGateway = ReturnType<typeof createGoogleApiGateway>;
