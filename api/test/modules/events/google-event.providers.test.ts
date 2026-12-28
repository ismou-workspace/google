import { CalendarEventSchema } from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity, ProviderEntityList } from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import type { GoogleCalendarListEntry } from '../../../src/modules/calendars/google-calendar.mapper';
import { eventEntityIdOf, type GoogleEvent } from '../../../src/modules/events/google-event.mapper';
import { createGoogleEventProviders } from '../../../src/modules/events/google-event.providers';
import { ADA, createGoogleTestApp, GRACE, providedPath } from '../../support/google-test-app';

const EVENT = 'calendar.event';
const CALENDAR = 'calendar.calendar';
const events = providedPath(EVENT);
const MAIN = 'ada@gmail.com';
const WORK = 'team@group.calendar.google.com';
const HOLIDAYS = 'fr.french#holiday@group.v.calendar.google.com';
const BUSY = 'boss@example.com';
const OCCURRENCE = 'series1_20260601T070000Z';
const RANGE = new URLSearchParams({ from: '2026-05-01T00:00:00Z', to: '2026-07-01T00:00:00Z' });

const calendarList = (): GoogleCalendarListEntry[] => [
  { id: MAIN, summary: 'Ada', accessRole: 'owner', primary: true, timeZone: 'Europe/Paris' },
  { id: WORK, summary: 'Team', accessRole: 'writer', timeZone: 'Europe/Paris' },
  { id: HOLIDAYS, summary: 'Holidays in France', accessRole: 'reader' },
  { id: BUSY, summary: 'Boss', accessRole: 'freeBusyReader' },
];

const googleEvents = (): Record<string, GoogleEvent[]> => ({
  [MAIN]: [
    {
      id: OCCURRENCE,
      recurringEventId: 'series1',
      summary: 'Standup',
      htmlLink: 'https://www.google.com/calendar/event?eid=e1',
      created: '2026-01-01T10:00:00.000Z',
      updated: '2026-01-02T10:00:00.000Z',
      start: { dateTime: '2026-06-01T09:00:00+02:00', timeZone: 'Europe/Paris' },
      end: { dateTime: '2026-06-01T09:15:00+02:00', timeZone: 'Europe/Paris' },
    },
    { id: 'gone', status: 'cancelled', start: {}, end: {} },
  ],
  [WORK]: [
    {
      id: 'review',
      summary: 'Review',
      start: { dateTime: '2026-06-02T14:00:00+02:00' },
      end: { dateTime: '2026-06-02T15:00:00+02:00' },
    },
  ],
  [HOLIDAYS]: [
    {
      id: 'pentecost',
      summary: 'Pentecost',
      start: { date: '2026-05-25' },
      end: { date: '2026-05-26' },
    },
  ],
  [BUSY]: [
    {
      id: 'busy',
      start: { dateTime: '2026-06-03T10:00:00Z' },
      end: { dateTime: '2026-06-03T11:00:00Z' },
    },
  ],
});

const setup = () =>
  createGoogleTestApp({ google: { calendars: calendarList(), events: googleEvents() } });

const listOf = async (response: Response) =>
  ((await response.json()) as ProviderEntityList).entities;

const newEvent = {
  title: 'Climbing',
  start: '2026-06-04T16:00:00.000Z',
  end: '2026-06-04T18:00:00.000Z',
  timeZone: 'Europe/Paris',
};

describe('Google events, provided as calendar.event', () => {
  it('lists the events of a range across every calendar, as occurrences in their calendar', async () => {
    const test = setup();

    const entities = await listOf(
      await test.asCore(`${events}?${RANGE}`, { permission: 'calendar.event:read' }),
    );

    expect(entities.map(({ id, parentId }) => ({ id, parentId }))).toEqual([
      { id: eventEntityIdOf(MAIN, OCCURRENCE), parentId: MAIN },
      { id: eventEntityIdOf(WORK, 'review'), parentId: WORK },
      { id: eventEntityIdOf(HOLIDAYS, 'pentecost'), parentId: HOLIDAYS },
    ]);
    expect(entities[0]).toMatchObject({
      url: 'https://www.google.com/calendar/event?eid=e1',
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-02T10:00:00.000Z',
      data: {
        title: 'Standup',
        start: '2026-06-01T07:00:00.000Z',
        timeZone: 'Europe/Paris',
        recurrence: null,
        createdBy: { accountId: ADA, appId: 'google' },
      },
    });
    for (const { data } of entities) expect(CalendarEventSchema.parse(data)).toEqual(data);
    const listed = test.google.requests.filter(({ path }) => path.endsWith('/events'));
    // Free/busy calendars tell no events.
    expect(listed.map(({ path }) => path.split('/')[4])).toEqual([MAIN, WORK, HOLIDAYS]);
    expect(listed[0]?.query.get('singleEvents')).toBe('true');
    expect(listed[0]?.query.get('timeMin')).toBe('2026-05-01T00:00:00.000Z');
  });

  it('searches every calendar at any date, one occurrence per series', async () => {
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();
    const at = (offset: number) => ({
      start: { dateTime: day(offset) },
      end: { dateTime: day(offset + 0.01) },
    });
    const occurrence = (series: string, offset: number, summary: string): GoogleEvent => ({
      id: `${series}_${offset}`,
      recurringEventId: series,
      summary,
      ...at(offset),
    });
    const test = createGoogleTestApp({
      google: {
        calendars: calendarList(),
        events: {
          [MAIN]: [
            { id: 'yoga', summary: 'Yoga', recurrence: ['RRULE:FREQ=WEEKLY'], ...at(-7) },
            occurrence('yoga', -7, 'Yoga'),
            occurrence('yoga', 1, 'Yoga'),
            occurrence('yoga', 8, 'Yoga'),
            { id: 'old', summary: 'Old yoga', recurrence: ['RRULE:COUNT=2'], ...at(-90) },
            occurrence('old', -90, 'Old yoga'),
            occurrence('old', -83, 'Old yoga'),
          ],
          [WORK]: [
            { id: 'mats', summary: 'Shopping', description: 'Yoga mats', ...at(-400) },
            { id: 'other', summary: 'Review', ...at(2) },
          ],
          [BUSY]: [{ id: 'hidden', summary: 'Yoga', ...at(3) }],
        },
      },
    });
    const search = (words: string, options: object = {}) =>
      test.asCore(`${events}?${new URLSearchParams({ search: words })}`, {
        permission: 'calendar.event:read',
        ...options,
      });

    expect((await listOf(await search('yoga'))).map(({ id }) => id)).toEqual([
      eventEntityIdOf(MAIN, 'yoga_1'),
      eventEntityIdOf(MAIN, 'old_-83'),
      eventEntityIdOf(WORK, 'mats'),
    ]);
    const shared = { actorId: GRACE, within: { type: CALENDAR, id: WORK } };
    expect((await listOf(await search('yoga', shared))).map(({ id }) => id)).toEqual([
      eventEntityIdOf(WORK, 'mats'),
    ]);
    expect((await search(' ')).status).toBe(400);
  });

  it('refuses a list without a range', async () => {
    const test = setup();
    const response = await test.asCore(events, { permission: 'calendar.event:read' });
    expect(response.status).toBe(400);
  });

  it('lists and reads only the events of the shared calendar within a share', async () => {
    const test = setup();
    const within = { type: CALENDAR, id: WORK };
    const asGrace = { permission: 'calendar.event:read', actorId: GRACE, within } as const;

    const entities = await listOf(await test.asCore(`${events}?${RANGE}`, asGrace));
    expect(entities.map(({ id }) => id)).toEqual([eventEntityIdOf(WORK, 'review')]);

    const outside = await test.asCore(
      providedPath(EVENT, eventEntityIdOf(MAIN, OCCURRENCE)),
      asGrace,
    );
    expect(outside.status).toBe(404);
    const inside = await test.asCore(providedPath(EVENT, eventEntityIdOf(WORK, 'review')), asGrace);
    expect(inside.status).toBe(200);
    expect(test.google.requests.some(({ path }) => path.includes(MAIN))).toBe(false);
  });

  it('lists only the shared event within a share of that event', async () => {
    const test = setup();
    const id = eventEntityIdOf(MAIN, OCCURRENCE);

    const entities = await listOf(
      await test.asCore(`${events}?${RANGE}`, {
        permission: 'calendar.event:read',
        actorId: GRACE,
        within: { type: EVENT, id },
      }),
    );

    expect(entities.map((entity) => entity.id)).toEqual([id]);
  });

  it('reads nothing for an id that names no Google event', async () => {
    const test = setup();
    const response = await test.asCore(providedPath(EVENT, 'not-an-event'), {
      permission: 'calendar.event:read',
    });
    expect(response.status).toBe(410);
  });

  it('creates an event in a calendar, a series as a rule, and none in a read-only calendar', async () => {
    const test = setup();
    const create = (calendarId: string) =>
      test.asCore(`${events}?parent=${encodeURIComponent(calendarId)}`, {
        permission: 'calendar.event:write',
        method: 'POST',
        body: { ...newEvent, recurrence: { frequency: 'weekly', weekdays: ['TH'] } },
      });

    const created = await create(WORK);
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      id: eventEntityIdOf(WORK, 'new1'),
      parentId: WORK,
    });
    expect(test.google.requests.at(-1)).toMatchObject({
      method: 'POST',
      path: `/calendar/v3/calendars/${WORK}/events`,
      body: {
        summary: 'Climbing',
        start: { dateTime: '2026-06-04T16:00:00.000Z', timeZone: 'Europe/Paris', date: null },
        recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TH'],
      },
    });

    const refused = await create(HOLIDAYS);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: {
        message:
          "Google lets this account only see “Holidays in France”: its events can't be changed.",
      },
    });
  });

  it('changes an occurrence alone, never making it repeat', async () => {
    const test = setup();
    const path = providedPath(EVENT, eventEntityIdOf(MAIN, OCCURRENCE));
    const update = (body: object) =>
      test.asCore(path, { permission: 'calendar.event:write', method: 'PATCH', body });

    const updated = await update({ ...newEvent, title: 'Late standup' });
    expect(updated.status).toBe(200);
    expect(((await updated.json()) as ProviderEntity).data).toMatchObject({
      title: 'Late standup',
    });
    const patch = test.google.requests.at(-1);
    expect(patch).toMatchObject({
      method: 'PATCH',
      path: `/calendar/v3/calendars/${MAIN}/events/${OCCURRENCE}`,
    });
    expect(patch?.body).not.toHaveProperty('recurrence');

    const repeating = await update({ ...newEvent, recurrence: { frequency: 'daily' } });
    expect(repeating.status).toBe(400);
  });

  it("moves an event to another of the account's calendars at Google", async () => {
    const test = setup();

    const moved = await test.asCore(
      `${providedPath(EVENT, eventEntityIdOf(WORK, 'review'))}?parent=${encodeURIComponent(MAIN)}`,
      { permission: 'calendar.event:write', method: 'PATCH' },
    );

    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({
      id: eventEntityIdOf(MAIN, 'review'),
      parentId: MAIN,
      data: { title: 'Review' },
    });
    const move = test.google.requests.at(-1);
    expect(move).toMatchObject({
      method: 'POST',
      path: `/calendar/v3/calendars/${WORK}/events/review/move`,
    });
    expect(move?.query.get('destination')).toBe(MAIN);
  });

  it('deletes an event, but none of a read-only calendar', async () => {
    const test = setup();
    const remove = (calendarId: string, eventId: string) =>
      test.asCore(providedPath(EVENT, eventEntityIdOf(calendarId, eventId)), {
        permission: 'calendar.event:write',
        method: 'DELETE',
      });

    expect((await remove(WORK, 'review')).status).toBe(204);
    expect(test.google.data.events[WORK]?.[0]?.status).toBe('cancelled');
    expect((await remove(HOLIDAYS, 'pentecost')).status).toBe(403);
    expect(test.google.data.events[HOLIDAYS]).toHaveLength(1);
  });

  it('has no events without a Google account, and writes none', async () => {
    const test = setup();

    const entities = await listOf(
      await test.asCore(`${events}?${RANGE}`, {
        ownerId: GRACE,
        permission: 'calendar.event:read',
      }),
    );
    expect(entities).toEqual([]);
    const created = await test.asCore(`${events}?parent=${encodeURIComponent(MAIN)}`, {
      ownerId: GRACE,
      permission: 'calendar.event:write',
      method: 'POST',
      body: newEvent,
    });
    expect(created.status).toBe(409);
    expect(test.google.requests).toEqual([]);
  });

  it("says Google can't be reached when the network fails", async () => {
    const test = setup();
    test.google.becomeUnreachable();

    const response = await test.asCore(`${events}?${RANGE}`, { permission: 'calendar.event:read' });

    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { message: string } }).error.message).toMatch(
      /^Google can't be reached: Connect Timeout Error/,
    );
  });
});

describe('the calendar of an event', () => {
  it('is told by its id, without asking Google', async () => {
    const provider = createGoogleEventProviders({
      google: {} as never,
      calendars: {} as never,
    })[EVENT];
    const call = {
      ownerId: ADA,
      actorId: ADA,
      appId: 'calendar',
      within: undefined,
      place: undefined,
    };

    expect(await provider?.ancestors?.(call, eventEntityIdOf(WORK, 'review'))).toEqual([
      { type: CALENDAR, id: WORK },
    ]);
    expect(await provider?.ancestors?.(call, 'no-event')).toEqual([]);
  });
});
