import type { GoogleApiGateway } from '../connections/google-api.gateway';
import type { GoogleService } from '../connections/google-services';

/** A count is asked for no longer than this: the page doesn't wait on a slow one. */
const COUNT_TIMEOUT_MS = 2_000;
const KEPT_MS = 5 * 60 * 1000;

/** How many contacts and calendars Google holds; for files, the bytes they take in Drive. */
export type GoogleCounts = Partial<Record<GoogleService, number>>;

export interface GoogleCountsOptions {
  google: Pick<GoogleApiGateway, 'request' | 'isNotResponding'>;
}

export function createGoogleCounts({ google }: GoogleCountsOptions) {
  const kept = new Map<string, { value: number; until: number }>();

  async function ask<Body>(accountId: string, url: string): Promise<Body | undefined> {
    const answer = await google.request<Body>(accountId, url, {
      signal: AbortSignal.timeout(COUNT_TIMEOUT_MS),
    });
    return answer?.body;
  }

  const counters: Record<GoogleService, (accountId: string) => Promise<number | undefined>> = {
    async contacts(accountId) {
      const body = await ask<{ totalPeople?: number }>(
        accountId,
        'https://people.googleapis.com/v1/people/me/connections?pageSize=1&personFields=names',
      );
      return body && (body.totalPeople ?? 0);
    },
    async calendar(accountId) {
      const body = await ask<{ items?: unknown[] }>(
        accountId,
        'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250',
      );
      return body && (body.items?.length ?? 0);
    },
    // Google doesn't count files: the space they take in Drive is what it says.
    async drive(accountId) {
      const body = await ask<{ storageQuota?: { usageInDrive?: string } }>(
        accountId,
        'https://www.googleapis.com/drive/v3/about?fields=storageQuota',
      );
      const bytes = body?.storageQuota?.usageInDrive;
      return bytes === undefined ? undefined : Number(bytes);
    },
  };

  async function count(accountId: string, service: GoogleService): Promise<number | undefined> {
    const key = `${accountId} ${service}`;
    const known = kept.get(key);
    // While Google isn't responding, only asking it again tells that it is back.
    if (known && known.until > Date.now() && !google.isNotResponding(accountId)) return known.value;
    // A count that fails is left out: the page says the rest.
    const value = await counters[service](accountId).catch(() => undefined);
    if (value !== undefined) kept.set(key, { value, until: Date.now() + KEPT_MS });
    return value;
  }

  return {
    async of(accountId: string, services: readonly GoogleService[]): Promise<GoogleCounts> {
      const counts: GoogleCounts = {};
      await Promise.all(
        services.map(async (service) => {
          const value = await count(accountId, service);
          if (value !== undefined) counts[service] = value;
        }),
      );
      return counts;
    },

    /** The account's link changed: what was counted was another's. */
    forget(accountId: string) {
      for (const key of kept.keys()) if (key.startsWith(`${accountId} `)) kept.delete(key);
    },
  };
}

export type GoogleCountsService = ReturnType<typeof createGoogleCounts>;
