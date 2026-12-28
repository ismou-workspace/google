import type { ProviderCall, Providers, TypeProvider } from '@ismou-workspace/app-server';
import {
  CALENDAR_TYPE_ID,
  type CalendarEvent,
  CalendarEventInputSchema,
  EVENT_OPERATIONS,
  EVENT_TYPE_ID,
  EventListParamsSchema,
  EventResponseSchema,
  EventSearchParamsSchema,
  EventWithParamsSchema,
  eventSearchRank,
  MAX_EVENT_SEARCH_RESULTS,
  OccurrenceReferenceSchema,
  OccurrenceUpdateSchema,
} from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import type { GoogleCalendarGateway } from '../calendars/google-calendar.gateway';
import type { GoogleCalendarListEntry } from '../calendars/google-calendar.mapper';
import { type GoogleApiGateway, unlessNotFound } from '../connections/google-api.gateway';
import {
  done,
  operationBody,
  parseInput,
  parseOrRefuse,
  requireMethod,
} from '../providing/provider-input';
import { createGoogleEventGateway } from './google-event.gateway';
import {
  eventEntityIdOf,
  eventEntityOf,
  type GoogleEvent,
  parseEventEntityId,
  seriesIdOf,
} from './google-event.mapper';
import { createGoogleEventService } from './google-event.service';
import { createGoogleEventTools } from './google-event-tools';

export interface GoogleEventProvidersOptions {
  google: Pick<GoogleApiGateway, 'request' | 'requestLinked'>;
  calendars: GoogleCalendarGateway;
}

const startOf = (event: GoogleEvent) => Date.parse(event.start.dateTime ?? event.start.date ?? '');

/**
 * The events of the owner's Google calendars, provided as `calendar.event` in their calendar
 * (`calendar.calendar`): read and changed at Google, never copied. A list takes a range (series
 * come as their occurrences, which Google expands), words or people, at any date. Guests are
 * Google's to email: whatever changes an event that has some tells them.
 */
export function createGoogleEventProviders({
  google,
  calendars,
}: GoogleEventProvidersOptions): Providers {
  const events = createGoogleEventGateway({ google });
  const service = createGoogleEventService({ events, calendars });

  const entities = (
    found: readonly GoogleEvent[],
    entry: GoogleCalendarListEntry,
    ownerId: string,
  ) =>
    found
      .filter((event) => event.status !== 'cancelled')
      .map((event) => eventEntityOf(event, { ownerId, entry }));

  /** The events of one calendar overlapping the range, occurrences of series one by one. */
  async function listCalendar(
    ownerId: string,
    entry: GoogleCalendarListEntry,
    { from, to }: { from: string; to: string },
  ) {
    const found = await events.all(ownerId, entry.id, {
      timeMin: new Date(from).toISOString(),
      timeMax: new Date(to).toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
    });
    return entities(found, entry, ownerId);
  }

  /**
   * The events of one calendar Google finds for `words`, at any date. An event is an occurrence
   * here, never a whole series: each series found comes as its occurrence under way or next,
   * or as its last once every one has ended.
   */
  async function searchCalendar(ownerId: string, entry: GoogleCalendarListEntry, words: string) {
    const now = new Date().toISOString();
    const [coming, begun] = await Promise.all([
      events.page(ownerId, entry.id, {
        q: words,
        timeMin: now,
        singleEvents: 'true',
        orderBy: 'startTime',
      }),
      events.page(ownerId, entry.id, { q: words, timeMax: now }),
    ]);
    const found = new Map<string, GoogleEvent>();
    // The coming ones first, soonest first: the first seen of a series stands for it.
    for (const event of coming.items ?? []) {
      const key = event.recurringEventId ?? event.id;
      if (event.status !== 'cancelled' && !found.has(key)) found.set(key, event);
    }
    const past = (begun.items ?? []).filter((event) => event.status !== 'cancelled');
    const ended = await Promise.all(
      past
        .filter((event) => event.recurrence && !found.has(event.id))
        .map(async (series) => {
          const instances = await events.instances(ownerId, entry.id, series.id, { timeMax: now });
          const last = instances
            .filter((event) => event.status !== 'cancelled')
            .sort((left, right) => startOf(right) - startOf(left))[0];
          return { id: series.id, last };
        }),
    );
    for (const { id, last } of ended) if (last) found.set(id, last);
    for (const event of past) {
      const key = event.recurringEventId ?? event.id;
      if (!event.recurrence && !found.has(key)) found.set(key, event);
    }
    return entities([...found.values()], entry, ownerId);
  }

  /** Those whose titles match first; the coming ones soonest first, then the past, latest first. */
  function ordered(
    found: readonly ProviderEntity[],
    rankOf: (event: CalendarEvent) => number | undefined,
    limit = MAX_EVENT_SEARCH_RESULTS,
  ): ProviderEntity[] {
    const now = Date.now();
    const placed = found.flatMap((entity) => {
      const data = entity.data as CalendarEvent;
      const rank = rankOf(data);
      const past = Date.parse(data.end) <= now;
      const start = Date.parse(data.start);
      return rank === undefined ? [] : [{ entity, rank, past, order: past ? -start : start }];
    });
    return placed
      .sort(
        (left, right) =>
          left.rank - right.rank ||
          Number(left.past) - Number(right.past) ||
          left.order - right.order,
      )
      .slice(0, limit)
      .map(({ entity }) => entity);
  }

  const read = ({ ownerId }: ProviderCall, entityId: string) => service.read(ownerId, entityId);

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

  const inEveryCalendar = async (
    call: ProviderCall,
    ask: (entry: GoogleCalendarListEntry) => Promise<ProviderEntity[]>,
  ) => (await Promise.all((await calendarsOf(call)).map(ask))).flat();

  /** A shared event: itself only, or the occurrences of a shared series in the range. */
  async function listShared(call: ProviderCall, id: string, range?: { from: string; to: string }) {
    const event = await unlessNotFound(read(call, id));
    if (!event) return [];
    const data = event.data as CalendarEvent;
    const ids = parseEventEntityId(id);
    if (range && data.recurrence && ids) {
      const entry = await calendars.find(call.ownerId, ids.calendarId);
      const found = await events.instances(call.ownerId, ids.calendarId, ids.eventId, {
        timeMin: new Date(range.from).toISOString(),
        timeMax: new Date(range.to).toISOString(),
      });
      return entities(found, entry, call.ownerId);
    }
    const inRange =
      !range ||
      (Date.parse(data.start) < Date.parse(range.to) &&
        Date.parse(data.end) > Date.parse(range.from));
    return inRange ? [event] : [];
  }

  async function list(call: ProviderCall, params: Record<string, string>) {
    const sharedId = call.within?.type === EVENT_TYPE_ID ? call.within.id : undefined;
    if (params.search !== undefined) {
      const { search, limit } = parseOrRefuse(EventSearchParamsSchema, params);
      const found = sharedId
        ? await listShared(call, sharedId)
        : await inEveryCalendar(call, (entry) => searchCalendar(call.ownerId, entry, search));
      return ordered(found, (event) => eventSearchRank(event, search), limit);
    }
    if (params.with !== undefined) {
      const { with: addresses, limit } = parseOrRefuse(EventWithParamsSchema, params);
      const found = sharedId
        ? await listShared(call, sharedId)
        : await inEveryCalendar(call, async (entry) => {
            const lists = await Promise.all(
              addresses.map((address) => searchCalendar(call.ownerId, entry, address)),
            );
            return [...new Map(lists.flat().map((event) => [event.id, event])).values()];
          });
      return ordered(
        found,
        ({ guests }) =>
          guests.some(({ address }) => address && addresses.includes(address)) ? 0 : undefined,
        limit,
      );
    }
    const range = parseOrRefuse(EventListParamsSchema, params);
    const found = sharedId
      ? await listShared(call, sharedId, range)
      : await inEveryCalendar(call, (entry) => listCalendar(call.ownerId, entry, range));
    return found.slice(0, range.limit);
  }

  const provider: TypeProvider = {
    list,
    read,

    async contains(_call, ancestor, entityId) {
      const ids = parseEventEntityId(entityId);
      if (ancestor.type === CALENDAR_TYPE_ID) return ids?.calendarId === ancestor.id;
      const series = parseEventEntityId(ancestor.id);
      return (
        ancestor.type === EVENT_TYPE_ID &&
        ids !== undefined &&
        series?.calendarId === ids.calendarId &&
        seriesIdOf(ids.eventId) === series.eventId
      );
    },

    // Live updates: its series and calendar, told by its id, without asking Google.
    async ancestors(_call, entityId) {
      const ids = parseEventEntityId(entityId);
      if (!ids) return [];
      const series = seriesIdOf(ids.eventId);
      return [
        ...(series ? [{ type: EVENT_TYPE_ID, id: eventEntityIdOf(ids.calendarId, series) }] : []),
        { type: CALENDAR_TYPE_ID, id: ids.calendarId },
      ];
    },

    async create({ ownerId }, calendarId, input) {
      if (calendarId === null) {
        throw new HTTPException(400, { message: 'An event is created in a calendar.' });
      }
      const fields = await parseInput(CalendarEventInputSchema, input);
      return service.create(ownerId, calendarId, fields);
    },

    async update({ ownerId }, entityId, { parentId, input }) {
      const fields = input ? await parseInput(CalendarEventInputSchema, input) : undefined;
      return service.update(ownerId, entityId, parentId, fields);
    },

    async delete({ ownerId }, entityId) {
      await service.remove(ownerId, await service.load(ownerId, entityId, { writing: true }));
    },

    tools: createGoogleEventTools({ service, calendars }),

    operations: {
      [EVENT_OPERATIONS.trash]: async ({ ownerId }, entityId, request) => {
        requireMethod(request, 'POST');
        await service.remove(ownerId, await service.load(ownerId, entityId, { writing: true }));
        return done();
      },
      [EVENT_OPERATIONS.restore]: async ({ ownerId }, entityId, request) => {
        requireMethod(request, 'POST');
        await service.restore(ownerId, entityId);
        return done();
      },
      [EVENT_OPERATIONS.deleteOccurrence]: async ({ ownerId }, entityId, request) => {
        const { start } = await operationBody(OccurrenceReferenceSchema, request);
        await service.removeOccurrence(ownerId, entityId, start);
        return done();
      },
      [EVENT_OPERATIONS.updateOccurrence]: async ({ ownerId }, entityId, request) => {
        const { start, event } = await operationBody(OccurrenceUpdateSchema, request);
        return Response.json(await service.updateOccurrence(ownerId, entityId, start, event));
      },
      [EVENT_OPERATIONS.restoreOccurrence]: async ({ ownerId }, entityId, request) => {
        const { start } = await operationBody(OccurrenceReferenceSchema, request);
        await service.restoreOccurrence(ownerId, entityId, start);
        return done();
      },
      [EVENT_OPERATIONS.respond]: async ({ ownerId, actorId }, entityId, request) => {
        const { answer, occurrence } = await operationBody(EventResponseSchema, request);
        if (actorId !== ownerId) {
          throw new HTTPException(403, { message: 'Only the invited person answers.' });
        }
        return Response.json(await service.respond(ownerId, entityId, answer, occurrence));
      },
    },
  };

  return { [EVENT_TYPE_ID]: provider };
}
