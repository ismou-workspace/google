import { APP_PROTOCOL_PATHS, CORE_API_PATHS, fillPath } from '@ismou-workspace/contracts';
import type { InvitationState, MailInvitation } from '@ismou-workspace/mail-contracts';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { GoogleEvent } from '../../../src/modules/events/google-event.mapper';
import { ADA, createGoogleTestApp, GRACE } from '../../support/google-test-app';

const TYPE = 'mail.invitation';

const event = (change: Partial<GoogleEvent> = {}): GoogleEvent => ({
  id: 'lunch',
  iCalUID: 'lunch@example.com',
  summary: 'Lunch',
  htmlLink: 'https://calendar.google.com/event?eid=lunch',
  start: { dateTime: '2027-01-05T12:00:00Z', timeZone: 'UTC' },
  end: { dateTime: '2027-01-05T13:00:00Z', timeZone: 'UTC' },
  organizer: { email: 'bob@example.com', displayName: 'Bob' },
  attendees: [
    { email: 'bob@example.com', responseStatus: 'accepted', organizer: true },
    { email: 'ada@gmail.com', self: true, responseStatus: 'needsAction' },
  ],
  ...change,
});

const icsOf = ({ method = 'REQUEST', sequence = 0, rid = '' } = {}) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    'UID:lunch@example.com',
    `SEQUENCE:${sequence}`,
    'DTSTAMP:20261228T100000Z',
    'DTSTART:20270105T120000Z',
    'DTEND:20270105T130000Z',
    ...(rid ? [`RECURRENCE-ID:${rid}`] : []),
    'SUMMARY:Lunch as emailed',
    'ORGANIZER:mailto:bob@example.com',
    'ATTENDEE:mailto:ada@gmail.com',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

function setup({
  events = [event()],
  ics = icsOf(),
  mail = {},
}: {
  events?: GoogleEvent[];
  ics?: string;
  mail?: Partial<MailInvitation>;
} = {}) {
  const data: MailInvitation = {
    from: 'bob@example.com',
    addresses: ['ada@gmail.com'],
    authenticated: true,
    autoFile: false,
    ...mail,
  };
  const routes = new Hono()
    .get(CORE_API_PATHS.entityOperation, (context) => context.body(ics))
    .get(CORE_API_PATHS.entity, (context) => context.json({ entity: { data } }));
  const test = createGoogleTestApp({
    routes,
    google: {
      calendars: [{ id: 'ada@gmail.com', summary: 'Ada', accessRole: 'owner', primary: true }],
      events: { 'ada@gmail.com': events },
    },
  });

  const act = async (
    action: string,
    { ownerId = ADA, via = null as { type: string; id: string } | null } = {},
  ) =>
    test.app.request(fillPath(APP_PROTOCOL_PATHS.handledAction, { type: TYPE, action }), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${await test.core.handlerToken({ subject: ownerId, callerAppId: 'mail' })}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        entity: { type: TYPE, providerId: 'mail', ownerId, id: 'email', via },
        kind: 'invitation',
        grant: { accessToken: 'grant', expiresAt: new Date(Date.now() + 60_000).toISOString() },
      }),
    });
  const state = async (action: string) => (await (await act(action)).json()) as InvitationState;
  const writes = () => test.google.requests.filter(({ method }) => method !== 'GET');
  return { ...test, act, state, writes };
}

describe('invitations in email, at Google', () => {
  it('shows the event Google holds of the UID, and changes nothing', async () => {
    const test = setup();
    expect(await test.state('look')).toMatchObject({
      known: true,
      status: 'new',
      title: 'Lunch',
      organizer: 'Bob',
      answer: 'needs-action',
      warning: null,
      url: 'https://calendar.google.com/event?eid=lunch',
    });
    expect(test.writes()).toEqual([]);
  });

  it('answers at Google, which tells the organizer, and adds no event', async () => {
    const test = setup();
    expect(await test.state('accept')).toMatchObject({ answer: 'accepted', status: 'current' });
    const [write, ...others] = test.writes();
    expect(others).toEqual([]);
    expect(write?.method).toBe('PATCH');
    expect(write?.query.get('sendUpdates')).toBe('all');
    expect(write?.body).toMatchObject({
      attendees: [{ responseStatus: 'accepted' }, { responseStatus: 'accepted' }],
    });
  });

  it('answers one occurrence of a series', async () => {
    const series = event({ recurrence: ['RRULE:FREQ=WEEKLY'] });
    const instance = event({
      id: 'lunch_20270105T120000Z',
      recurringEventId: 'lunch',
      originalStartTime: { dateTime: '2027-01-05T12:00:00Z' },
    });
    const test = setup({
      events: [series, instance],
      ics: icsOf({ rid: '20270105T120000Z' }),
    });
    expect((await test.act('decline')).status).toBe(200);
    expect(test.writes()[0]?.path).toContain('lunch_20270105T120000Z');
  });

  it('refuses a replaced invitation, a wrong sender and a share', async () => {
    const replaced = setup({ events: [event({ sequence: 2 })] });
    expect(await replaced.state('look')).toMatchObject({ status: 'outdated' });
    expect((await replaced.act('accept')).status).toBe(409);

    const forged = setup({ mail: { from: 'eve@example.com' } });
    expect(await forged.state('look')).toMatchObject({ warning: 'sender' });
    expect((await forged.act('accept')).status).toBe(409);

    expect((await setup().act('accept', { via: { type: 'mail.email', id: 'e' } })).status).toBe(
      403,
    );
    expect(replaced.writes()).toEqual([]);
    expect(forged.writes()).toEqual([]);
  });

  it('says when Google doesn’t have it, and shows nothing without a Google account', async () => {
    const test = setup({ events: [] });
    expect(await test.state('look')).toMatchObject({
      known: false,
      title: 'Lunch as emailed',
      url: null,
    });
    expect((await test.act('accept')).status).toBe(409);
    const none = await setup().act('look', { ownerId: GRACE });
    expect(await none.json()).toMatchObject({ known: false, status: 'unreadable' });
  });
});
