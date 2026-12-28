import { TZDate } from '@date-fns/tz';
import type { CalendarEvent, CalendarEventFields } from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import {
  type GoogleCalendarListEntry,
  isWritable,
  paletteColorOf,
} from '../calendars/google-calendar.mapper';
import { addressOf, answerOf, type GoogleAttendee, guestsOf } from './google-guests';
import { recurrenceOf, rruleOf } from './google-recurrence';

/** Where the times of a calendar that tells none are meant. */
const DEFAULT_TIME_ZONE = 'UTC';

/** A time of Google's Calendar API: a day (all-day events) or an instant. */
export interface GoogleEventTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

/** A time as the bridge writes it: the other kind cleared (`null`), since writes are patches. */
type GoogleEventTimeChange = { [Key in keyof GoogleEventTime]: string | null };

/** An event of Google's Calendar API, as far as the platform's events go. */
export interface GoogleEvent {
  id: string;
  iCalUID?: string;
  status?: string;
  /** Raised by the organizer when the time changes. */
  sequence?: number;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  created?: string;
  updated?: string;
  start: GoogleEventTime;
  end: GoogleEventTime;
  recurrence?: string[];
  /** Set on an occurrence of a series: the series it belongs to. */
  recurringEventId?: string;
  /** The start an occurrence has in its series' rule, wherever it was moved. */
  originalStartTime?: GoogleEventTime;
  attendees?: GoogleAttendee[];
  organizer?: { email?: string; displayName?: string; self?: boolean };
}

const ID_SEPARATOR = '.';

/**
 * An event's id on the platform: its calendar's id (base64url: it holds `@`, `#` and dots) and
 * Google's event id (letters, digits and `_`), so that an id alone finds the event at Google.
 */
export const eventEntityIdOf = (calendarId: string, eventId: string) =>
  `${Buffer.from(calendarId).toString('base64url')}${ID_SEPARATOR}${eventId}`;

/** The calendar and the Google event an id names; `undefined` when it names none. */
export function parseEventEntityId(
  entityId: string,
): { calendarId: string; eventId: string } | undefined {
  const separator = entityId.indexOf(ID_SEPARATOR);
  if (separator <= 0 || separator === entityId.length - 1) return undefined;
  const encoded = entityId.slice(0, separator);
  const calendarId = Buffer.from(encoded, 'base64url').toString('utf8');
  // Decoding forgives what isn't base64url: only an id that encodes back is one.
  if (!calendarId || Buffer.from(calendarId).toString('base64url') !== encoded) return undefined;
  return { calendarId, eventId: entityId.slice(separator + 1) };
}

/** Google names an occurrence after its series and its start (`<series>_20260105T090000Z`). */
const OCCURRENCE_SUFFIX = /_\d{8}(T\d{6}Z)?$/;

/** The series an occurrence's Google id belongs to; `undefined` for any other event. */
export const seriesIdOf = (eventId: string): string | undefined =>
  OCCURRENCE_SUFFIX.test(eventId) ? eventId.replace(OCCURRENCE_SUFFIX, '') : undefined;

/** The instant a day (`YYYY-MM-DD`) starts at in `timeZone`. */
function midnightOf(date: string, timeZone: string): string {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(new TZDate(year, month - 1, day, timeZone).getTime()).toISOString();
}

/** The day (`YYYY-MM-DD`) an instant falls on in `timeZone`. */
const dayOf = (instant: string, timeZone: string) =>
  new TZDate(instant, timeZone).toISOString().slice(0, 10);

export const instantOf = ({ date, dateTime }: GoogleEventTime, timeZone: string) =>
  date ? midnightOf(date, timeZone) : new Date(dateTime ?? 0).toISOString();

export const zoneOf = (event: GoogleEvent, entry: Pick<GoogleCalendarListEntry, 'timeZone'>) =>
  event.start.timeZone ?? entry.timeZone ?? DEFAULT_TIME_ZONE;

export interface EventContext {
  ownerId: string;
  /** The calendar it is in. */
  entry: GoogleCalendarListEntry;
  /** Of a series read by its id: the starts removed or changed alone. */
  exceptions?: string[];
}

/** Who invited the account, when it was: an event it organizes is its own. */
function invitationOf({ organizer, attendees }: GoogleEvent) {
  const self = attendees?.find((attendee) => attendee.self);
  const address = addressOf(organizer?.email);
  return self && organizer && !organizer.self && address
    ? {
        organizer: { name: organizer.displayName ?? null, address },
        answer: answerOf(self.responseStatus),
      }
    : { organizer: null, answer: null };
}

/**
 * A Google event, as an event of the owner. Lists hold the occurrences of series one by one
 * (Google expands them); a series read by its id says its rule.
 */
export function eventOf(
  event: GoogleEvent,
  { ownerId, entry, exceptions = [] }: EventContext,
): CalendarEvent {
  const timeZone = zoneOf(event, entry);
  const start = instantOf(event.start, timeZone);
  const day = dayOf(start, timeZone);
  const { recurringEventId, originalStartTime } = event;
  return {
    title: event.summary ?? '',
    description: event.description ?? null,
    location: event.location ?? null,
    allDay: event.start.date !== undefined,
    start,
    end: instantOf(event.end, timeZone),
    timeZone,
    recurrence: event.recurrence
      ? recurrenceOf(event.recurrence, {
          month: Number(day.slice(5, 7)),
          day: Number(day.slice(8, 10)),
        })
      : null,
    exceptions,
    guests: guestsOf(event.attendees),
    series:
      recurringEventId && originalStartTime
        ? {
            id: eventEntityIdOf(entry.id, recurringEventId),
            start: instantOf(originalStartTime, timeZone),
          }
        : null,
    color: paletteColorOf(entry.backgroundColor),
    // Google reminds of its own.
    reminder: null,
    ...invitationOf(event),
    untold: false,
    createdBy: { accountId: ownerId, appId: 'google' },
  };
}

/** A Google event of a calendar, in the envelope a provider answers. */
export function eventEntityOf(event: GoogleEvent, context: EventContext): ProviderEntity {
  return {
    id: eventEntityIdOf(context.entry.id, event.id),
    parentId: context.entry.id,
    url: event.htmlLink ?? null,
    createdAt: event.created ? new Date(event.created).toISOString() : null,
    updatedAt: event.updated ? new Date(event.updated).toISOString() : null,
    ...(!isWritable(context.entry) && { writable: false }),
    data: eventOf(event, context),
  };
}

/** A start or an end, as Google's: a day for an all-day event, an instant otherwise. */
const googleTimeOf = (
  instant: string,
  { allDay, timeZone }: Pick<CalendarEventFields, 'allDay' | 'timeZone'>,
): GoogleEventTimeChange =>
  allDay
    ? { date: dayOf(instant, timeZone), dateTime: null, timeZone: null }
    : { date: null, dateTime: new Date(instant).toISOString(), timeZone };

/** What the bridge writes of an event (an insertion, or a patch keeping the rest at Google). */
export interface GoogleEventChange {
  summary?: string;
  description?: string;
  location?: string;
  start?: GoogleEventTimeChange;
  end?: GoogleEventTimeChange;
  recurrence?: string[];
  attendees?: GoogleAttendee[];
  status?: 'confirmed' | 'cancelled';
}

/**
 * An event's fields, as Google's event. `rule` false: the rule stays as Google has it (an
 * occurrence changed alone, or a series whose rule the platform can't say).
 */
export function googleEventOf(
  fields: CalendarEventFields,
  { rule = true, attendees }: { rule?: boolean; attendees?: GoogleAttendee[] | undefined } = {},
): GoogleEventChange {
  return {
    summary: fields.title,
    description: fields.description ?? '',
    location: fields.location ?? '',
    // Google's all-day end is exclusive too: the day after the last one.
    start: googleTimeOf(fields.start, fields),
    end: googleTimeOf(fields.end, fields),
    ...(rule && { recurrence: fields.recurrence ? [rruleOf(fields.recurrence)] : [] }),
    ...(attendees && { attendees }),
  };
}
