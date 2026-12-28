import { HTTPException } from 'hono/http-exception';
import { calendarUrl } from '../calendars/google-calendar.gateway';
import type { GoogleCalendarListEntry } from '../calendars/google-calendar.mapper';
import type { GoogleApiGateway } from '../connections/google-api.gateway';
import { type GoogleEvent, type GoogleEventChange, instantOf, zoneOf } from './google-event.mapper';

/* The events of one calendar at Google. */

/** The most events Google gives per page. */
const PAGE_SIZE = 2500;

export interface GoogleEventPage {
  items?: GoogleEvent[];
  nextPageToken?: string;
}

export const eventNotFound = () => new HTTPException(404, { message: 'Event not found.' });

const eventsUrl = (calendarId: string) => `${calendarUrl(calendarId)}/events`;
const eventUrl = (calendarId: string, eventId: string) =>
  `${eventsUrl(calendarId)}/${encodeURIComponent(eventId)}`;

/** Google emails the guests of what is written, when there are any. */
const told = (tell: boolean) => (tell ? '?sendUpdates=all' : '');

export interface GoogleEventGatewayOptions {
  google: Pick<GoogleApiGateway, 'request' | 'requestLinked'>;
}

export function createGoogleEventGateway({ google }: GoogleEventGatewayOptions) {
  /** One page of a calendar's events, or of a series' instances; none without a linked account. */
  async function page(
    ownerId: string,
    url: string,
    query: Record<string, string>,
  ): Promise<GoogleEventPage> {
    const params = new URLSearchParams({ maxResults: String(PAGE_SIZE), ...query });
    const found = await google.request<GoogleEventPage>(ownerId, `${url}?${params}`);
    return found?.body ?? {};
  }

  async function allPages(ownerId: string, url: string, query: Record<string, string>) {
    const events: GoogleEvent[] = [];
    let pageToken: string | undefined;
    do {
      const found = await page(ownerId, url, { ...query, ...(pageToken && { pageToken }) });
      events.push(...(found.items ?? []));
      pageToken = found.nextPageToken;
    } while (pageToken);
    return events;
  }

  /** The event, cancelled or not. Without a Google account: a 409, never a 404. */
  const get = (ownerId: string, calendarId: string, eventId: string) =>
    google.requestLinked<GoogleEvent>(ownerId, eventUrl(calendarId, eventId));

  return {
    get,
    page: (ownerId: string, calendarId: string, query: Record<string, string>) =>
      page(ownerId, eventsUrl(calendarId), query),
    all: (ownerId: string, calendarId: string, query: Record<string, string>) =>
      allPages(ownerId, eventsUrl(calendarId), query),
    instances: (
      ownerId: string,
      calendarId: string,
      seriesId: string,
      query: Record<string, string>,
    ) => allPages(ownerId, `${eventUrl(calendarId, seriesId)}/instances`, query),

    /** The occurrence of a series starting at `originalStart` in its rule, removed or not. */
    async occurrence(
      ownerId: string,
      entry: GoogleCalendarListEntry,
      seriesId: string,
      originalStart: string,
    ): Promise<GoogleEvent> {
      const series = await get(ownerId, entry.id, seriesId);
      const zone = zoneOf(series, entry);
      const wanted = Date.parse(originalStart);
      const found = await allPages(ownerId, `${eventUrl(entry.id, seriesId)}/instances`, {
        originalStart: series.start.date
          ? new Date(wanted).toLocaleDateString('en-CA', { timeZone: zone })
          : new Date(wanted).toISOString(),
        showDeleted: 'true',
      });
      const instance = found.find(
        ({ originalStartTime }) =>
          originalStartTime && Date.parse(instantOf(originalStartTime, zone)) === wanted,
      );
      if (!instance) throw eventNotFound();
      return instance;
    },

    insert: (ownerId: string, calendarId: string, event: GoogleEventChange, tell: boolean) =>
      google.requestLinked<GoogleEvent>(ownerId, `${eventsUrl(calendarId)}${told(tell)}`, {
        method: 'POST',
        body: JSON.stringify(event),
      }),

    patch: (
      ownerId: string,
      calendarId: string,
      eventId: string,
      change: GoogleEventChange,
      tell: boolean,
    ) =>
      google.requestLinked<GoogleEvent>(ownerId, `${eventUrl(calendarId, eventId)}${told(tell)}`, {
        method: 'PATCH',
        body: JSON.stringify(change),
      }),

    move: (
      ownerId: string,
      calendarId: string,
      eventId: string,
      destination: string,
      tell: boolean,
    ) =>
      google.requestLinked<GoogleEvent>(
        ownerId,
        `${eventUrl(calendarId, eventId)}/move?${new URLSearchParams({
          destination,
          ...(tell && { sendUpdates: 'all' }),
        })}`,
        { method: 'POST' },
      ),

    remove: (ownerId: string, calendarId: string, eventId: string, tell: boolean) =>
      google.requestLinked(ownerId, `${eventUrl(calendarId, eventId)}${told(tell)}`, {
        method: 'DELETE',
      }),
  };
}

export type GoogleEventGateway = ReturnType<typeof createGoogleEventGateway>;
