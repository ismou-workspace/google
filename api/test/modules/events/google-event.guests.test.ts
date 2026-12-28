import type { ToolResult } from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import type { GoogleCalendarListEntry } from '../../../src/modules/calendars/google-calendar.mapper';
import { eventEntityIdOf, type GoogleEvent } from '../../../src/modules/events/google-event.mapper';
import { createGoogleTestApp, providedPath } from '../../support/google-test-app';

const EVENT = 'calendar.event';
const MAIN = 'ada@gmail.com';
const START = '2026-06-01T07:00:00.000Z';
const NEXT = '2026-06-08T07:00:00.000Z';

const calendarList = (): GoogleCalendarListEntry[] => [
  { id: MAIN, summary: 'Ada', accessRole: 'owner', primary: true, timeZone: 'Europe/Paris' },
];

const at = (instant: string) => ({ dateTime: instant, timeZone: 'Europe/Paris' });
const end = (instant: string) => at(new Date(Date.parse(instant) + 900_000).toISOString());
const occurrence = (start: string): GoogleEvent => ({
  id: `series_${start.replace(/[-:]|\.000/g, '')}`,
  recurringEventId: 'series',
  originalStartTime: at(start),
  summary: 'Standup',
  start: at(start),
  end: end(start),
});

const attendees = [
  { email: MAIN, self: true, organizer: true, responseStatus: 'accepted' },
  { email: 'Grace@example.com', displayName: 'Grace', responseStatus: 'declined' },
  { email: 'room@resource.calendar.google.com', resource: true },
];

const events = (): Record<string, GoogleEvent[]> => ({
  [MAIN]: [
    {
      id: 'series',
      iCalUID: 'series@google.com',
      summary: 'Standup',
      recurrence: ['RRULE:FREQ=WEEKLY'],
      start: at(START),
      end: end(START),
    },
    occurrence(START),
    occurrence(NEXT),
    { id: 'lunch', summary: 'Lunch', start: at(START), end: end(START), attendees },
    {
      id: 'invited',
      summary: 'Party',
      start: at(START),
      end: end(START),
      organizer: { email: 'boss@example.com', displayName: 'Boss' },
      attendees: [
        { email: 'boss@example.com', organizer: true, responseStatus: 'accepted' },
        { email: MAIN, self: true, responseStatus: 'needsAction' },
      ],
    },
  ],
});

const setup = () =>
  createGoogleTestApp({ google: { calendars: calendarList(), events: events() } });

type Test = ReturnType<typeof setup>;

const write = { permission: 'calendar.event:write' as const };
const id = (eventId: string) => eventEntityIdOf(MAIN, eventId);
const toolPath = (tool: string) => `${providedPath(EVENT)}/tools/${tool}`;

const stored = (test: Test, eventId: string) =>
  test.google.data.events[MAIN]?.find((event) => event.id === eventId);

async function run(test: Test, tool: string, call: object) {
  const response = await test.asCore(toolPath(tool), { ...write, method: 'POST', body: call });
  return {
    status: response.status,
    body: (await response.json()) as ToolResult & { error?: { needs?: string } },
  };
}

const operation = (test: Test, eventId: string, name: string, body: object = {}) =>
  test.asCore(`${providedPath(EVENT, id(eventId))}/operations/${name}`, {
    ...write,
    method: 'POST',
    body,
  });

const times = { start: NEXT, end: '2026-06-08T08:00:00.000Z', timeZone: 'Europe/Paris' };

describe('guests of a Google event', () => {
  it('leave the account itself and the rooms out, and say who invited', async () => {
    const test = setup();
    const read = async (eventId: string) =>
      (await (
        await test.asCore(providedPath(EVENT, id(eventId)), { permission: 'calendar.event:read' })
      ).json()) as { data: Record<string, unknown> };

    expect((await read('lunch')).data).toMatchObject({
      guests: [{ name: 'Grace', address: 'grace@example.com', answer: 'declined' }],
      organizer: null,
      answer: null,
    });
    expect((await read('invited')).data).toMatchObject({
      organizer: { name: 'Boss', address: 'boss@example.com' },
      answer: 'needs-action',
    });
  });

  it('are told by Google of a change, a guest kept keeping their answer', async () => {
    const test = setup();

    const response = await test.asCore(providedPath(EVENT, id('lunch')), {
      ...write,
      method: 'PATCH',
      body: {
        title: 'Lunch',
        ...times,
        guests: [
          { name: null, address: 'grace@example.com' },
          { name: 'Alan', address: 'alan@example.com' },
        ],
      },
    });

    expect(response.status).toBe(200);
    expect(test.google.requests.at(-1)?.query.get('sendUpdates')).toBe('all');
    expect(stored(test, 'lunch')?.attendees).toEqual([
      attendees[0],
      attendees[2],
      attendees[1],
      { email: 'alan@example.com', displayName: 'Alan' },
    ]);
  });

  it('are never written to by a tool without a question', async () => {
    const test = setup();
    const calls = [
      ['reschedule', { entity: id('lunch'), input: times }],
      ['edit', { entity: id('lunch'), input: { title: 'Late lunch' } }],
      ['cancel', { entity: id('lunch'), input: {} }],
      [
        'schedule',
        { input: { title: 'Tea', ...times, guests: [{ name: null, address: 'g@example.com' }] } },
      ],
    ] as const;

    for (const [tool, call] of calls) {
      const { status, body } = await run(test, tool, call);
      expect([tool, status, body.error?.needs]).toEqual([tool, 409, 'invite']);
    }
    expect(test.google.requests.every(({ method }) => method === 'GET')).toBe(true);

    const agreed = await run(test, 'edit', {
      entity: id('lunch'),
      input: { title: 'Late lunch' },
      confirmed: true,
    });
    expect(agreed.status).toBe(200);
    expect(agreed.body.undo).toBeUndefined();
  });

  it('are answered for on an invitation, once agreed', async () => {
    const test = setup();
    const call = { entity: id('invited'), input: { answer: 'accepted' } };

    const asked = await run(test, 'respond', call);
    expect(asked.body.error?.needs).toBe('send');

    const done = await run(test, 'respond', { ...call, confirmed: true });
    expect(done.status).toBe(200);
    expect(stored(test, 'invited')?.attendees?.[1]?.responseStatus).toBe('accepted');
  });
});

describe('the occurrences of a series', () => {
  const one = 'series_20260608T070000Z';

  it('are removed and put back', async () => {
    const test = setup();

    expect((await operation(test, 'series', 'delete-occurrence', { start: NEXT })).status).toBe(
      204,
    );
    expect(stored(test, one)?.status).toBe('cancelled');
    const series = (await (
      await test.asCore(providedPath(EVENT, id('series')), { permission: 'calendar.event:read' })
    ).json()) as { data: { exceptions: string[]; recurrence: object } };
    expect(series.data.exceptions).toContain(NEXT);
    expect(series.data.recurrence).toMatchObject({ frequency: 'weekly' });

    expect((await operation(test, 'series', 'restore-occurrence', { start: NEXT })).status).toBe(
      204,
    );
    expect(stored(test, one)?.status).toBe('confirmed');
  });

  it('are changed alone, and the change undone by a tool', async () => {
    const test = setup();

    const changed = await run(test, 'edit', {
      entity: id('series'),
      input: { title: 'Retro', occurrence: NEXT },
    });
    expect(changed.status).toBe(200);
    expect(stored(test, one)?.summary).toBe('Retro');
    expect(stored(test, 'series')?.summary).toBe('Standup');
    expect(changed.body.undo).toEqual({
      tool: 'restore',
      entity: id('series'),
      input: { occurrence: NEXT },
    });

    const { tool, ...call } = changed.body.undo as { tool: string };
    expect((await run(test, tool, call)).status).toBe(200);
    expect(stored(test, one)?.summary).toBe('Standup');
  });

  it('answer for themselves where they lie', async () => {
    const test = setup();

    const response = await test.asCore(providedPath(EVENT, id(one)), {
      permission: 'calendar.event:read',
    });

    expect(((await response.json()) as { data: object }).data).toMatchObject({
      series: { id: id('series'), start: NEXT },
    });
  });
});

describe('the trash of Google events', () => {
  it('cancels an event and brings it back, or says Google no longer has it', async () => {
    const test = setup();

    expect((await operation(test, 'lunch', 'trash')).status).toBe(204);
    expect(stored(test, 'lunch')?.status).toBe('cancelled');
    expect((await operation(test, 'lunch', 'restore')).status).toBe(204);
    expect(stored(test, 'lunch')?.status).toBe('confirmed');

    const lost = await operation(test, 'never', 'restore');
    expect(lost.status).toBe(409);
    expect(await lost.text()).toContain('Google no longer has it.');
  });
});

describe('looking for events with people', () => {
  it('finds those inviting one of the addresses', async () => {
    const test = setup();

    const response = await test.asCore(
      `${providedPath(EVENT)}?${new URLSearchParams({ with: 'Grace@example.com' })}`,
      { permission: 'calendar.event:read' },
    );

    const { entities } = (await response.json()) as { entities: { id: string }[] };
    expect(entities.map((entity) => entity.id)).toEqual([id('lunch')]);
  });
});

describe('a turned off calendar service', () => {
  it('refuses its tools too', async () => {
    const test = setup();
    await test.turn('calendar', false);

    const { status } = await run(test, 'cancel', { entity: id('lunch'), input: {} });

    expect(status).toBe(409);
    expect(stored(test, 'lunch')?.status).toBeUndefined();
  });
});
