import { HTTPException } from 'hono/http-exception';
import type { GoogleApiGateway } from '../connections/google-api.gateway';
import { type GoogleCalendarListEntry, isWritable } from './google-calendar.mapper';

export const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
/** The most calendars Google gives per page. */
const PAGE_SIZE = 250;

export interface GoogleCalendarGatewayOptions {
  google: Pick<GoogleApiGateway, 'request' | 'requestLinked'>;
}

/** A calendar of the account's list at Google, in a URL. */
export const calendarListEntryUrl = (calendarId: string) =>
  `${CALENDAR_API}/users/me/calendarList/${encodeURIComponent(calendarId)}`;

/** A calendar at Google, in a URL. */
export const calendarUrl = (calendarId: string) =>
  `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}`;

/**
 * The account's calendar list at Google: the calendars it owns, those shared with it and those
 * it subscribed to, with what it may do with each.
 */
export function createGoogleCalendarGateway({ google }: GoogleCalendarGatewayOptions) {
  return {
    /** Every calendar of the list; `undefined` when the account linked no Google account. */
    async list(ownerId: string): Promise<GoogleCalendarListEntry[] | undefined> {
      const entries: GoogleCalendarListEntry[] = [];
      let pageToken: string | undefined;
      do {
        const query = new URLSearchParams({
          maxResults: String(PAGE_SIZE),
          ...(pageToken && { pageToken }),
        });
        const page = await google.request<{
          items?: GoogleCalendarListEntry[];
          nextPageToken?: string;
        }>(ownerId, `${CALENDAR_API}/users/me/calendarList?${query}`);
        if (!page) return undefined;
        entries.push(...(page.body.items ?? []));
        pageToken = page.body.nextPageToken;
      } while (pageToken);
      return entries;
    },

    /**
     * One calendar of the list: a 404 when it isn't there, a 409 when the account linked no
     * Google account (never a 404: the core would take the calendar for gone, and drop its shares).
     */
    async find(ownerId: string, calendarId: string): Promise<GoogleCalendarListEntry> {
      return google.requestLinked<GoogleCalendarListEntry>(
        ownerId,
        calendarListEntryUrl(calendarId),
      );
    },

    /**
     * A calendar whose events the account may change: a 409 when it linked no Google account,
     * a 404 when the calendar isn't in its list, a 403 when Google lets it only read it.
     */
    async writable(ownerId: string, calendarId: string): Promise<GoogleCalendarListEntry> {
      const entry = await google.requestLinked<GoogleCalendarListEntry>(
        ownerId,
        calendarListEntryUrl(calendarId),
      );
      if (!isWritable(entry)) {
        throw new HTTPException(403, {
          message: `Google lets this account only see “${entry.summaryOverride ?? entry.summary ?? calendarId}”: its events can't be changed.`,
        });
      }
      return entry;
    },
  };
}

export type GoogleCalendarGateway = ReturnType<typeof createGoogleCalendarGateway>;
