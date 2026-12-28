import type { CalendarEventFields, Reply } from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import type { GoogleCalendarGateway } from '../calendars/google-calendar.gateway';
import { eventNotFound, type GoogleEventGateway } from './google-event.gateway';
import {
  eventEntityOf,
  eventOf,
  type GoogleEvent,
  googleEventOf,
  instantOf,
  parseEventEntityId,
  zoneOf,
} from './google-event.mapper';
import { answering, attendeesOf, guestsOf } from './google-guests';

/* What can be done with one event of the owner's Google calendars, operations and tools alike. */

export interface GoogleEventServiceOptions {
  events: GoogleEventGateway;
  calendars: GoogleCalendarGateway;
}

/** The calendar and the Google event an id names: a 404 when it names none. */
export function idsOf(entityId: string) {
  const ids = parseEventEntityId(entityId);
  if (!ids) throw eventNotFound();
  return ids;
}

/** Whether anyone is invited: what is written is then told to them. */
const hasGuests = ({ attendees }: GoogleEvent) => guestsOf(attendees).length > 0;

export function createGoogleEventService({ events, calendars }: GoogleEventServiceOptions) {
  /** The starts removed from a series, or changed alone. */
  async function exceptionsOf(
    ownerId: string,
    calendarId: string,
    series: GoogleEvent,
    zone: string,
  ): Promise<string[]> {
    if (!series.iCalUID) return [];
    const found = await events.all(ownerId, calendarId, {
      iCalUID: series.iCalUID,
      showDeleted: 'true',
    });
    return found.flatMap(({ recurringEventId, originalStartTime }) =>
      recurringEventId === series.id && originalStartTime
        ? [instantOf(originalStartTime, zone)]
        : [],
    );
  }

  /** The event, in its calendar; a cancelled one is gone. */
  async function load(ownerId: string, entityId: string, { writing = false } = {}) {
    const { calendarId, eventId } = idsOf(entityId);
    const [entry, event] = await Promise.all([
      writing ? calendars.writable(ownerId, calendarId) : calendars.find(ownerId, calendarId),
      events.get(ownerId, calendarId, eventId),
    ]);
    if (event.status === 'cancelled') throw eventNotFound();
    return { entry, event };
  }

  /**
   * The event a write is about: the entity itself, or with `occurrence` that one of its series
   * (the entity may name the series or one of its occurrences).
   */
  async function target(ownerId: string, entityId: string, occurrence: string | undefined) {
    const found = await load(ownerId, entityId, { writing: true });
    if (occurrence === undefined) return found;
    const seriesId = found.event.recurringEventId ?? found.event.id;
    const instance = await events.occurrence(ownerId, found.entry, seriesId, occurrence);
    return { entry: found.entry, event: instance };
  }

  const entityOf = (
    ownerId: string,
    { entry, event }: Awaited<ReturnType<typeof load>>,
    exceptions?: string[],
  ) => eventEntityOf(event, { ownerId, entry, ...(exceptions && { exceptions }) });

  return {
    load,
    target,
    entityOf,
    hasGuests,

    async read(ownerId: string, entityId: string): Promise<ProviderEntity> {
      const found = await load(ownerId, entityId);
      const { entry, event } = found;
      const exceptions = event.recurrence
        ? await exceptionsOf(ownerId, entry.id, event, zoneOf(event, entry))
        : undefined;
      return entityOf(ownerId, found, exceptions);
    },

    /** The event as the platform's, to change from. */
    dataOf: (ownerId: string, { entry, event }: Awaited<ReturnType<typeof load>>) =>
      eventOf(event, { ownerId, entry }),

    async create(ownerId: string, calendarId: string, fields: CalendarEventFields) {
      const entry = await calendars.writable(ownerId, calendarId);
      const attendees = fields.guests.length > 0 ? attendeesOf(fields.guests) : undefined;
      const event = await events.insert(
        ownerId,
        calendarId,
        googleEventOf(fields, { attendees }),
        fields.guests.length > 0,
      );
      return entityOf(ownerId, { entry, event });
    },

    /** Writes the event's fields, and moves it when `parentId` names another calendar. */
    async update(
      ownerId: string,
      entityId: string,
      parentId: string | undefined,
      fields: CalendarEventFields | undefined,
    ) {
      let { entry, event } = await load(ownerId, entityId, { writing: true });
      const destination =
        parentId !== undefined && parentId !== entry.id
          ? await calendars.writable(ownerId, parentId)
          : undefined;
      if (fields) {
        const occurrence = event.recurringEventId !== undefined;
        if (occurrence && fields.recurrence) {
          throw new HTTPException(400, {
            message:
              'This is one occurrence of a Google series: it changes alone, and does not repeat.',
          });
        }
        // A rule the platform can't say is kept, unless another one replaces it.
        const unsayable =
          event.recurrence !== undefined &&
          eventOf(event, { ownerId, entry }).recurrence === null &&
          fields.recurrence === null;
        const tell = hasGuests(event) || fields.guests.length > 0;
        event = await events.patch(
          ownerId,
          entry.id,
          event.id,
          googleEventOf(fields, {
            rule: !occurrence && !unsayable,
            attendees: tell ? attendeesOf(fields.guests, event.attendees) : undefined,
          }),
          tell,
        );
      }
      if (destination) {
        event = await events.move(ownerId, entry.id, event.id, destination.id, hasGuests(event));
        entry = destination;
      }
      return entityOf(ownerId, { entry, event });
    },

    /** Removes an event: Google keeps it cancelled, so it can come back. */
    async remove(ownerId: string, found: Awaited<ReturnType<typeof load>>) {
      const { entry, event } = found;
      await events.remove(ownerId, entry.id, event.id, hasGuests(event));
    },

    /** Brings a removed event back. */
    async restore(ownerId: string, entityId: string): Promise<ProviderEntity> {
      const { calendarId, eventId } = idsOf(entityId);
      const entry = await calendars.writable(ownerId, calendarId);
      try {
        const removed = await events.get(ownerId, calendarId, eventId);
        const event = await events.patch(
          ownerId,
          calendarId,
          eventId,
          { status: 'confirmed' },
          hasGuests(removed),
        );
        return entityOf(ownerId, { entry, event });
      } catch (error) {
        if (error instanceof HTTPException && error.status === 404) {
          throw new HTTPException(409, { message: 'Google no longer has it.' });
        }
        throw error;
      }
    },

    async removeOccurrence(ownerId: string, entityId: string, occurrence: string) {
      const found = await target(ownerId, entityId, occurrence);
      await events.patch(
        ownerId,
        found.entry.id,
        found.event.id,
        { status: 'cancelled' },
        hasGuests(found.event),
      );
      return found;
    },

    /** One occurrence becomes `fields`, alone. */
    async updateOccurrence(
      ownerId: string,
      entityId: string,
      occurrence: string,
      fields: CalendarEventFields,
    ) {
      const { entry, event } = await target(ownerId, entityId, occurrence);
      const tell = hasGuests(event) || fields.guests.length > 0;
      const changed = await events.patch(
        ownerId,
        entry.id,
        event.id,
        {
          ...googleEventOf(fields, {
            rule: false,
            attendees: tell ? attendeesOf(fields.guests, event.attendees) : undefined,
          }),
          status: 'confirmed',
        },
        tell,
      );
      return entityOf(ownerId, { entry, event: changed });
    },

    /** An occurrence removed or changed becomes again what its series says. */
    async restoreOccurrence(ownerId: string, entityId: string, occurrence: string) {
      const found = await target(ownerId, entityId, occurrence);
      const { entry, event } = found;
      const series = await events.get(ownerId, entry.id, event.recurringEventId ?? event.id);
      const data = eventOf(series, { ownerId, entry });
      const length = Date.parse(data.end) - Date.parse(data.start);
      const start = new Date(occurrence).toISOString();
      const end = new Date(Date.parse(start) + length).toISOString();
      const tell = hasGuests(series) || hasGuests(event);
      const restored = await events.patch(
        ownerId,
        entry.id,
        event.id,
        {
          ...googleEventOf(
            { ...data, start, end, recurrence: null },
            { rule: false, attendees: tell ? series.attendees : undefined },
          ),
          status: 'confirmed',
        },
        tell,
      );
      return entityOf(ownerId, { entry, event: restored });
    },

    /** The account's answer to an invitation: Google tells the organizer. */
    async respond(
      ownerId: string,
      entityId: string,
      answer: Reply,
      occurrence: string | undefined,
    ) {
      const { entry, event } = await target(ownerId, entityId, occurrence);
      if (!eventOf(event, { ownerId, entry }).organizer || !event.attendees) {
        throw new HTTPException(409, { message: 'There is no invitation to answer.' });
      }
      const answered = await events.patch(
        ownerId,
        entry.id,
        event.id,
        { attendees: answering(event.attendees, answer) },
        true,
      );
      return entityOf(ownerId, { entry, event: answered });
    },
  };
}

export type GoogleEventService = ReturnType<typeof createGoogleEventService>;
