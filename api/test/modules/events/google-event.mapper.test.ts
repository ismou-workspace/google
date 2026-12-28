import { CalendarEventSchema } from '@ismou-workspace/calendar-contracts';
import { describe, expect, it } from 'vitest';
import {
  eventEntityIdOf,
  eventOf,
  googleEventOf,
  parseEventEntityId,
} from '../../../src/modules/events/google-event.mapper';
import { recurrenceOf, rruleOf } from '../../../src/modules/events/google-recurrence';

const entry = { id: 'ada@gmail.com', accessRole: 'owner' as const, timeZone: 'UTC' };

const ADA = '0a7d3c52-6f1e-4b8a-9c2d-1e4f5a6b7c8d';

const holiday = {
  title: 'Holiday',
  description: null,
  location: null,
  allDay: true,
  start: '2026-05-31T22:00:00.000Z',
  end: '2026-06-02T22:00:00.000Z',
  timeZone: 'Europe/Paris',
  recurrence: null,
  guests: [],
};

describe('Google event ids', () => {
  it('name the calendar and the event, whatever the calendar id holds', () => {
    const calendarId = 'fr.french#holiday@group.v.calendar.google.com';
    const id = eventEntityIdOf(calendarId, 'abc_20260601T070000Z');

    expect(id).toMatch(/^[\w-]+\.abc_20260601T070000Z$/);
    expect(parseEventEntityId(id)).toEqual({ calendarId, eventId: 'abc_20260601T070000Z' });
  });

  it('name nothing when they are not of the bridge', () => {
    expect(parseEventEntityId('no-separator')).toBeUndefined();
    expect(parseEventEntityId('.event')).toBeUndefined();
    expect(parseEventEntityId('YWRh.')).toBeUndefined();
    expect(parseEventEntityId('not*base64.event')).toBeUndefined();
  });
});

describe('Google events, as events', () => {
  it('maps a timed event and an all-day one, in their zones', () => {
    const timed = eventOf(
      {
        id: 'e1',
        summary: 'Standup',
        start: { dateTime: '2026-06-01T09:00:00+02:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2026-06-01T09:15:00+02:00', timeZone: 'Europe/Paris' },
      },
      { ownerId: ADA, entry },
    );
    expect(CalendarEventSchema.parse(timed)).toEqual(timed);
    expect(timed).toMatchObject({
      start: '2026-06-01T07:00:00.000Z',
      end: '2026-06-01T07:15:00.000Z',
      timeZone: 'Europe/Paris',
      allDay: false,
      recurrence: null,
      createdBy: { accountId: ADA, appId: 'google' },
    });

    const allDay = eventOf(
      { id: 'e2', start: { date: '2026-06-01' }, end: { date: '2026-06-02' } },
      { ownerId: ADA, entry: { ...entry, timeZone: 'Europe/Paris' } },
    );
    expect(allDay).toMatchObject({
      allDay: true,
      start: '2026-05-31T22:00:00.000Z',
      end: '2026-06-01T22:00:00.000Z',
      timeZone: 'Europe/Paris',
    });
  });

  it('maps fields back: days for an all-day event, clearing the instants', () => {
    expect(googleEventOf(holiday)).toMatchObject({
      start: { date: '2026-06-01', dateTime: null, timeZone: null },
      end: { date: '2026-06-03', dateTime: null, timeZone: null },
      recurrence: [],
    });
  });

  it('writes a series as a rule, and no rule for an occurrence', () => {
    const series = {
      ...holiday,
      recurrence: {
        frequency: 'weekly' as const,
        interval: 2,
        weekdays: ['MO' as const],
        nth: null,
        end: { kind: 'never' as const },
      },
    };
    expect(googleEventOf(series).recurrence).toEqual(['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO']);
    expect(googleEventOf(series, { rule: false })).not.toHaveProperty('recurrence');

    expect(
      rruleOf({
        frequency: 'weekly',
        interval: 2,
        weekdays: ['MO', 'TH'],
        nth: null,
        end: { kind: 'count', count: 5 },
      }),
    ).toBe('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;COUNT=5');
    expect(
      rruleOf({
        frequency: 'daily',
        interval: 1,
        weekdays: [],
        nth: null,
        end: { kind: 'until', date: '2026-07-01' },
      }),
    ).toBe('RRULE:FREQ=DAILY;INTERVAL=1;UNTIL=20260701T235959Z');
  });
});

describe('the rules of Google series', () => {
  const start = { month: 6, day: 9 };
  const say = (rule: string) => recurrenceOf([rule], start);

  it('are said as the platform’s, a weekday of the month included', () => {
    expect(say('RRULE:FREQ=MONTHLY;BYDAY=2TU;COUNT=3')).toEqual({
      frequency: 'monthly',
      interval: 1,
      weekdays: [],
      nth: { week: 2, day: 'TU' },
      end: { kind: 'count', count: 3 },
    });
    expect(say('RRULE:FREQ=MONTHLY;BYDAY=-1FR')?.nth).toEqual({ week: -1, day: 'FR' });
    expect(say('RRULE:FREQ=YEARLY;BYMONTH=6;BYMONTHDAY=9;UNTIL=20300609T000000Z')?.end).toEqual({
      kind: 'until',
      date: '2030-06-09',
    });
    expect(say('RRULE:FREQ=WEEKLY;WKST=SU;BYDAY=MO,TH')?.weekdays).toEqual(['MO', 'TH']);
  });

  it('are left unsaid when the platform can’t say them', () => {
    for (const rule of [
      'RRULE:FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1',
      'RRULE:FREQ=HOURLY',
      'RRULE:FREQ=DAILY;INTERVAL=1000',
      'RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15',
      'RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=SU',
      'RRULE:FREQ=YEARLY;BYMONTH=1',
    ]) {
      expect(say(rule)).toBeNull();
    }
    expect(recurrenceOf(['RRULE:FREQ=DAILY', 'RDATE:20260101'], start)).toBeNull();
  });
});
