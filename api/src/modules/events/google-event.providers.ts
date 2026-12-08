import type { ProviderCall, Providers, TypeProvider } from '@ismou-workspace/app-server';
import {
  CALENDAR_TYPE_ID,
  type CalendarEvent,
  CalendarEventInputSchema,
  EVENT_TYPE_ID,
  EventListParamsSchema,
} from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import { calendarUrl, type GoogleCalendarGateway } from '../calendars/google-calendar.gateway';
import type { GoogleCalendarListEntry } from '../calendars/google-calendar.mapper';
import { type GoogleApiGateway, unlessNotFound } from '../connections/google-api.gateway';
import { parseInput, parseOrRefuse } from '../providing/provider-input';
import {
  eventEntityOf,
  type GoogleEvent,
  googleEventOf,
  parseEventEntityId,
} from './google-event.mapper';

/** The most events Google gives per page. */
const PAGE_SIZE = 2500;
/** Where the times of a calendar that tells none are meant. */
const DEFAULT_TIME_ZONE = 'UTC';

export interface GoogleEventProvidersOptions {
  google: Pick<GoogleApiGateway, 'request' | 'requestLinked'>;
  calendars: GoogleCalendarGateway;
}

interface GoogleEventPage {
  items?: GoogleEvent[];
  nextPageToken?: string;
  /** The calendar's zone: where the times of events without one are meant. */
  timeZone?: string;
}

const notFound = () => new HTTPException(404, { message: 'Event not found.' });

const eventUrl = (calendarId: string, eventId: string) =>
  `${calendarUrl(calendarId)}/events/${encodeURIComponent(eventId)}`;

/** The Google event an id names: a 404 when it names none. */
function idsOf(entityId: string) {
  const ids = parseEventEntityId(entityId);
  if (!ids) throw notFound();
  return ids;
}

/**
 * The events of the owner's Google calendars, provided as `calendar.event` in their calendar
 * (`calendar.calendar`): read and changed at Google, never copied. A list takes a range; series
 * come as their occurrences (Google expands them), each an event changed alone; a new series is
 * written as a rule. An event moves between the account's calendars at Google (`events.move`).
 */
export function createGoogleEventProviders({
  google,
  calendars,
}: GoogleEventProvidersOptions): Providers {
  const entityOf = (event: GoogleEvent, entry: GoogleCalendarListEntry, ownerId: string) =>
    eventEntityOf(event, entry.id, ownerId, entry.timeZone ?? DEFAULT_TIME_ZONE);

  /** The events of one calendar overlapping the range, occurrences of series one by one. */
  async function listCalendar(
    ownerId: string,
    entry: GoogleCalendarListEntry,
    { from, to }: { from: string; to: string },
  ): Promise<ProviderEntity[]> {
    const events: ProviderEntity[] = [];
    let pageToken: string | undefined;
    do {
      const query = new URLSearchParams({
        timeMin: new Date(from).toISOString(),
        timeMax: new Date(to).toISOString(),
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: String(PAGE_SIZE),
        ...(pageToken && { pageToken }),
      });
      const page = await google.request<GoogleEventPage>(
        ownerId,
        `${calendarUrl(entry.id)}/events?${query}`,
      );
      if (!page) return [];
      const timeZone = entry.timeZone ?? page.body.timeZone ?? DEFAULT_TIME_ZONE;
      for (const event of page.body.items ?? []) {
        if (event.status !== 'cancelled') {
          events.push(eventEntityOf(event, entry.id, ownerId, timeZone));
        }
      }
      pageToken = page.body.nextPageToken;
    } while (pageToken);
    return events;
  }

  async function read({ ownerId }: ProviderCall, entityId: string): Promise<ProviderEntity> {
    const { calendarId, eventId } = idsOf(entityId);
    const [entry, event] = await Promise.all([
      calendars.find(ownerId, calendarId),
      // Without a linked Google account: a 409, never a 404 (the core would drop its shares).
      google.requestLinked<GoogleEvent>(ownerId, eventUrl(calendarId, eventId)),
    ]);
    if (event.status === 'cancelled') throw notFound();
    return entityOf(event, entry, ownerId);
  }

  /** The calendars a list covers: every one of the account's, or the one shared. */
  async function calendarsOf({ ownerId, within }: ProviderCall) {
    if (!within) {
      // Free/busy only: Google tells when, not what.
      const entries = (await calendars.list(ownerId)) ?? [];
      return entries.filter(({ accessRole }) => accessRole !== 'freeBusyReader');
    }
    if (within.type !== CALENDAR_TYPE_ID) return [];
    const entry = await unlessNotFound(calendars.find(ownerId, within.id));
    return entry ? [entry] : [];
  }

  const provider: TypeProvider = {
    async list(call, params) {
      const range = parseOrRefuse(EventListParamsSchema, params);
      if (call.within?.type === EVENT_TYPE_ID) {
        // A shared event: itself only, when it falls in the range.
        const event = await unlessNotFound(read(call, call.within.id));
        if (!event) return [];
        const { start, end } = event.data as CalendarEvent;
        const overlaps =
          Date.parse(start) < Date.parse(range.to) && Date.parse(end) > Date.parse(range.from);
        return overlaps ? [event] : [];
      }
      const covered = await calendarsOf(call);
      const lists = await Promise.all(
        covered.map((entry) => listCalendar(call.ownerId, entry, range)),
      );
      return lists.flat();
    },

    read,

    async contains(_call, ancestor, entityId) {
      return (
        ancestor.type === CALENDAR_TYPE_ID &&
        parseEventEntityId(entityId)?.calendarId === ancestor.id
      );
    },

    // Live updates: its calendar, told by its id, without asking Google.
    async ancestors(_call, entityId) {
      const calendarId = parseEventEntityId(entityId)?.calendarId;
      return calendarId === undefined ? [] : [{ type: CALENDAR_TYPE_ID, id: calendarId }];
    },

    async create({ ownerId }, calendarId, input) {
      if (calendarId === null) {
        throw new HTTPException(400, { message: 'An event is created in a calendar.' });
      }
      const fields = await parseInput(CalendarEventInputSchema, input);
      const entry = await calendars.writable(ownerId, calendarId);
      const created = await google.requestLinked<GoogleEvent>(
        ownerId,
        `${calendarUrl(calendarId)}/events`,
        { method: 'POST', body: JSON.stringify(googleEventOf(fields)) },
      );
      return entityOf(created, entry, ownerId);
    },

    async update({ ownerId }, entityId, { parentId, input }) {
      const { calendarId, eventId } = idsOf(entityId);
      const fields = input && (await parseInput(CalendarEventInputSchema, input));
      const source = await calendars.writable(ownerId, calendarId);
      const target =
        parentId !== undefined && parentId !== calendarId
          ? await calendars.writable(ownerId, parentId)
          : undefined;
      let event = await google.requestLinked<GoogleEvent>(ownerId, eventUrl(calendarId, eventId));
      if (event.status === 'cancelled') throw notFound();
      if (fields) {
        // An occurrence of a series changes alone, and never repeats.
        const occurrence = event.recurringEventId !== undefined;
        if (occurrence && fields.recurrence) {
          throw new HTTPException(400, {
            message:
              'This is one occurrence of a Google series: it changes alone, and does not repeat.',
          });
        }
        event = await google.requestLinked<GoogleEvent>(ownerId, eventUrl(calendarId, eventId), {
          method: 'PATCH',
          body: JSON.stringify(googleEventOf(fields, { occurrence })),
        });
      }
      if (!target) return entityOf(event, source, ownerId);
      const destination = new URLSearchParams({ destination: target.id });
      const moved = await google.requestLinked<GoogleEvent>(
        ownerId,
        `${eventUrl(calendarId, eventId)}/move?${destination}`,
        { method: 'POST' },
      );
      return entityOf(moved, target, ownerId);
    },

    async delete({ ownerId }, entityId) {
      const { calendarId, eventId } = idsOf(entityId);
      await calendars.writable(ownerId, calendarId);
      await google.requestLinked(ownerId, eventUrl(calendarId, eventId), { method: 'DELETE' });
    },
  };

  return { [EVENT_TYPE_ID]: provider };
}
