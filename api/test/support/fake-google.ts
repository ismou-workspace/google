import type { GoogleCalendarListEntry } from '../../src/modules/calendars/google-calendar.mapper';
import type { GooglePerson } from '../../src/modules/contacts/google-person.mapper';
import type { GoogleEvent } from '../../src/modules/events/google-event.mapper';
import { createFakeGoogleDrive, type FakeDriveFile } from './fake-google-drive';

/** What the fake Google holds for the one Google account linked in the tests. */
export interface FakeGoogleData {
  people: GooglePerson[];
  calendars: GoogleCalendarListEntry[];
  /** By calendar id. */
  events: Record<string, GoogleEvent[]>;
  /** What its Google Drive holds. */
  files: FakeDriveFile[];
}

export interface FakeGoogleRequest {
  method: string;
  /** The path, decoded segment by segment (`/calendar/v3/calendars/ada@gmail.com/events`). */
  path: string;
  query: URLSearchParams;
  authorization: string | null;
  /** Its headers, by lowercase name. */
  headers: Record<string, string>;
  body: unknown;
  /** Its body as it came (an upload's bytes). */
  text: string;
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const notFound = () => json({ error: { code: 404, message: 'Not Found' } }, 404);

/**
 * Google's People, Calendar and Drive APIs, and its OAuth server, in memory: what the bridge sent, and
 * with which token. `unreachable` makes every request fail as a connect timeout does.
 */
export function createFakeGoogle(data: FakeGoogleData) {
  const requests: FakeGoogleRequest[] = [];
  const revoked: string[] = [];
  let created = 0;
  const drive = createFakeGoogleDrive(data.files);
  const state: {
    unreachable: boolean;
    refreshError: string | undefined;
    driveScope: boolean;
  } = {
    unreachable: false,
    refreshError: undefined,
    driveScope: true,
  };

  const entry = (calendarId: string) => data.calendars.find(({ id }) => id === calendarId);
  const eventsOf = (calendarId: string) => {
    data.events[calendarId] ??= [];
    return data.events[calendarId];
  };

  function people(method: string, rest: string, body: Record<string, unknown>): Response {
    if (method === 'GET' && rest === 'me/connections')
      return json({ connections: data.people, totalPeople: data.people.length });
    if (method === 'POST' && rest === ':createContact') {
      created += 1;
      const person = { ...body, resourceName: `people/new${created}` } as GooglePerson;
      data.people.push(person);
      return json(person);
    }
    const [contactId = '', action] = rest.split(':');
    const index = data.people.findIndex(
      ({ resourceName }) => resourceName === `people/${contactId}`,
    );
    const person = data.people[index];
    if (!person) return notFound();
    if (method === 'GET' && !action) return json({ ...person, etag: `etag-${contactId}` });
    if (method === 'PATCH' && action === 'updateContact') {
      const updated = { ...person, ...body, resourceName: person.resourceName };
      data.people[index] = updated;
      return json(updated);
    }
    if (method === 'DELETE' && action === 'deleteContact') {
      data.people.splice(index, 1);
      return json({});
    }
    return notFound();
  }

  function calendarList(method: string, calendarId: string | undefined, body: object): Response {
    if (calendarId === undefined) {
      return method === 'GET' ? json({ items: data.calendars }) : notFound();
    }
    const found = entry(calendarId);
    if (!found) return notFound();
    if (method === 'GET') return json(found);
    if (method === 'PATCH') return json(Object.assign(found, body));
    if (method === 'DELETE') {
      data.calendars = data.calendars.filter(({ id }) => id !== calendarId);
      return new Response(null, { status: 204 });
    }
    return notFound();
  }

  const timeOf = ({ date, dateTime }: GoogleEvent['start']) => Date.parse(dateTime ?? date ?? '');
  /** The events in `timeMin` (their end) and `timeMax` (their start). */
  const within = (events: GoogleEvent[], query: URLSearchParams) => {
    const min = query.get('timeMin');
    const max = query.get('timeMax');
    return events.filter(
      ({ start, end }) =>
        (!min || !(timeOf(end) <= Date.parse(min))) &&
        (!max || !(timeOf(start) >= Date.parse(max))),
    );
  };
  /** A search (`q`): in series whole, or with `singleEvents` in occurrences, by start. */
  const listed = (events: GoogleEvent[], query: URLSearchParams) => {
    const uid = query.get('iCalUID');
    if (uid !== null) {
      const master = events.find(({ iCalUID }) => iCalUID === uid);
      return events.filter(
        (event) => event === master || (master && event.recurringEventId === master.id),
      );
    }
    const words = query.get('q')?.toLowerCase();
    if (words === undefined) return events;
    const single = query.get('singleEvents') === 'true';
    return within(events, query)
      .filter((event) => (single ? !event.recurrence : !event.recurringEventId))
      .filter(({ summary = '', location = '', description = '', attendees = [] }) =>
        `${summary} ${location} ${description} ${attendees.map(({ email }) => email).join(' ')}`
          .toLowerCase()
          .includes(words),
      )
      .sort((left, right) => timeOf(left.start) - timeOf(right.start));
  };

  function calendars(
    method: string,
    segments: string[],
    query: URLSearchParams,
    body: Record<string, unknown>,
  ): Response {
    const [calendarId, collection, eventId, action] = segments;
    if (calendarId === undefined) {
      if (method !== 'POST') return notFound();
      created += 1;
      const id = `new${created}@group.calendar.google.com`;
      data.calendars.push({ id, summary: String(body.summary), accessRole: 'owner' });
      return json({ id, summary: body.summary });
    }
    const calendar = entry(calendarId);
    if (!calendar) return notFound();
    if (collection === undefined) {
      if (method === 'PATCH') {
        calendar.summary = String(body.summary);
        return json({ id: calendarId, summary: calendar.summary });
      }
      if (method === 'DELETE') return calendarList('DELETE', calendarId, {});
      return notFound();
    }
    const events = eventsOf(calendarId);
    if (eventId === undefined) {
      if (method === 'GET') {
        return json({ timeZone: calendar.timeZone, items: listed(events, query) });
      }
      if (method !== 'POST') return notFound();
      created += 1;
      const event = { ...body, id: `new${created}` } as GoogleEvent;
      events.push(event);
      return json(event);
    }
    const index = events.findIndex(({ id }) => id === eventId);
    const event = events[index];
    if (method === 'GET' && action === 'instances') {
      const original = query.get('originalStart');
      const occurrences = events.filter(
        ({ recurringEventId, status, originalStartTime }) =>
          recurringEventId === eventId &&
          (query.get('showDeleted') === 'true' || status !== 'cancelled') &&
          (original === null ||
            Date.parse(originalStartTime?.dateTime ?? originalStartTime?.date ?? '') ===
              Date.parse(original)),
      );
      return json({ timeZone: calendar.timeZone, items: within(occurrences, query) });
    }
    if (!event) return notFound();
    if (method === 'GET' && !action) return json(event);
    if (method === 'PATCH' && !action) {
      const patched = { ...event, ...body, id: eventId } as GoogleEvent;
      events[index] = patched;
      return json(patched);
    }
    if (method === 'DELETE' && !action) {
      // Google keeps what is removed, cancelled.
      events[index] = { ...event, status: 'cancelled' };
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && action === 'move') {
      const destination = query.get('destination') ?? '';
      if (!entry(destination)) return notFound();
      events.splice(index, 1);
      eventsOf(destination).push(event);
      return json(event);
    }
    return notFound();
  }

  function respond(request: FakeGoogleRequest, host: string): Response {
    const { method, path, query } = request;
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (host === 'accounts.google.com' && path === '/.well-known/openid-configuration') {
      return json({
        issuer: 'https://accounts.google.com',
        authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
        token_endpoint: 'https://oauth2.googleapis.com/token',
        revocation_endpoint: 'https://oauth2.googleapis.com/revoke',
        jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
      });
    }
    if (host === 'oauth2.googleapis.com' && path === '/token') {
      if (state.refreshError) return json({ error: state.refreshError }, 400);
      return json({ access_token: 'renewed-token', token_type: 'Bearer', expires_in: 3600 });
    }
    if (host === 'oauth2.googleapis.com' && path === '/revoke') {
      revoked.push(query.get('token') ?? '');
      return new Response(null, { status: 200 });
    }
    const atDrive = /^\/(upload\/)?drive\//.test(path);
    if (atDrive && !state.driveScope) {
      return json(
        {
          error: {
            code: 403,
            message: 'Request had insufficient authentication scopes.',
            details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
          },
        },
        403,
      );
    }
    const drove = drive.respond(host, method, path, query, body, request.text);
    if (drove) return drove;
    const peoplePrefix = '/v1/people/';
    if (path.startsWith(peoplePrefix)) return people(method, path.slice(peoplePrefix.length), body);
    if (path === '/v1/people:createContact') return people(method, ':createContact', body);
    const segments = path.split('/').filter(Boolean);
    if (segments.slice(0, 4).join('/') === 'calendar/v3/users/me') {
      if (segments[4] === 'calendarList') return calendarList(method, segments[5], body);
    }
    if (segments.slice(0, 3).join('/') === 'calendar/v3/calendars') {
      return calendars(method, segments.slice(3), query, body);
    }
    return notFound();
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (state.unreachable) {
      throw new TypeError('fetch failed', {
        cause: Object.assign(
          new Error(
            `Connect Timeout Error (attempted address: ${new URL(request.url).host}:443, timeout: 10000ms)`,
          ),
          { code: 'UND_ERR_CONNECT_TIMEOUT' },
        ),
      });
    }
    const url = new URL(request.url);
    const text = request.method === 'GET' ? '' : await request.text();
    const contentType = request.headers.get('content-type') ?? '';
    const recorded: FakeGoogleRequest = {
      method: request.method,
      path: url.pathname.split('/').map(decodeURIComponent).join('/'),
      query: contentType.includes('form') ? new URLSearchParams(text) : url.searchParams,
      authorization: request.headers.get('authorization'),
      headers: Object.fromEntries(request.headers),
      body: text && contentType.includes('json') ? JSON.parse(text) : undefined,
      text,
    };
    requests.push(recorded);
    return respond(recorded, url.host);
  };

  return {
    fetch,
    requests,
    /** The refresh tokens the bridge asked Google to forget. */
    revoked,
    data,
    /** Every request from now on fails as behind a proxy that Node doesn't use. */
    becomeUnreachable() {
      state.unreachable = true;
    },
    /** The link was made before the bridge asked for Google Drive: Drive refuses its token. */
    withoutDriveScope() {
      state.driveScope = false;
    },
    /** Every refresh from now on is refused with this OAuth error (`invalid_grant`...). */
    refuseRefresh(error: string) {
      state.refreshError = error;
    },
  };
}

export type FakeGoogle = ReturnType<typeof createFakeGoogle>;
