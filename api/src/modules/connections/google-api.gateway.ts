import { HTTPException } from 'hono/http-exception';
import type { GoogleConnectionService } from './google-connection.service';

/** Google answers within this delay, or the request fails. */
const GOOGLE_REQUEST_TIMEOUT_MS = 15_000;
/** A file going either way takes longer. */
const GOOGLE_TRANSFER_TIMEOUT_MS = 120_000;
/** When Google asks to slow down, it is asked again after these delays. */
const RATE_LIMIT_DELAYS_MS = [1_000, 3_000];
/** How long a failure to reach Google says it isn't responding, unless it answered since. */
const NOT_RESPONDING_MS = 5 * 60 * 1000;

export interface GoogleApiGatewayOptions {
  connectionService: Pick<GoogleConnectionService, 'accessToken'>;
  /** Outbound HTTP to Google. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** How long to wait before asking again when Google slows the bridge down (tests). */
  rateLimitDelaysMs?: readonly number[];
}

/** For a request carrying a file, either way. */
export const transferSignal = () => AbortSignal.timeout(GOOGLE_TRANSFER_TIMEOUT_MS);

/** Whether Google asks to slow down (a 429, or a 403 naming a rate limit). */
async function slowedDown(response: Response): Promise<boolean> {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  const body = (await response
    .clone()
    .json()
    .catch(() => ({}))) as GoogleErrorBody;
  return (body.error?.errors ?? []).some(({ reason }) => /rateLimitExceeded/i.test(reason ?? ''));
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
    message: 'Allow access to Google again in Settings: Ismou needs your leave to reach this.',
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
  new HTTPException(409, { message: 'Connect Google in Settings first.' });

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
  rateLimitDelaysMs = RATE_LIMIT_DELAYS_MS,
}: GoogleApiGatewayOptions) {
  /** By account: when Google was last reached, and last wasn't. */
  const health = new Map<string, { failed: number; succeeded: number }>();

  function note(accountId: string, outcome: 'failed' | 'succeeded') {
    const known = health.get(accountId) ?? { failed: 0, succeeded: 0 };
    health.set(accountId, { ...known, [outcome]: Date.now() });
  }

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
        signal: init.signal ?? AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw googleUnreachable(error);
    }
  }

  /** Sends, asking again when Google slows the bridge down. */
  async function patiently(url: string, token: string, init: RequestInit): Promise<Response> {
    let response = await send(url, token, init);
    for (const delay of rateLimitDelaysMs) {
      if (!(await slowedDown(response))) return response;
      await new Promise((resume) => setTimeout(resume, delay));
      response = await send(url, token, init);
    }
    if (await slowedDown(response)) {
      throw new HTTPException(502, { message: 'Google asks to slow down: try again later.' });
    }
    return response;
  }

  /** Sends with the account's token, renewed once; `undefined` without a Google account. */
  async function authorized(accountId: string, url: string, init: RequestInit) {
    const token = await connectionService.accessToken(accountId);
    if (!token) return undefined;
    const response = await patiently(url, token, init);
    if (response.status !== 401) return response;
    const renewed = await connectionService.accessToken(accountId, token);
    return renewed ? patiently(url, renewed, init) : undefined;
  }

  /** Google's answer, when it accepted; `undefined` when the account linked no Google account. */
  async function respond(
    accountId: string,
    url: string,
    init: RequestInit = {},
  ): Promise<Response | undefined> {
    let response: Response | undefined;
    try {
      response = await authorized(accountId, url, init);
    } catch (error) {
      // Google out of reach, or failing while renewing the token.
      if (error instanceof HTTPException && error.status === 502) note(accountId, 'failed');
      throw error;
    }
    if (!response) return undefined;
    note(accountId, response.status >= 500 ? 'failed' : 'succeeded');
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
    /** Whether Google couldn't be reached for the account lately, and not reached since. */
    isNotResponding(accountId: string): boolean {
      const known = health.get(accountId);
      return (
        known !== undefined &&
        known.failed > known.succeeded &&
        Date.now() - known.failed < NOT_RESPONDING_MS
      );
    },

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
