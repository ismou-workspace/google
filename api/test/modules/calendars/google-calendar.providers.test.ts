import { CalendarSchema } from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity, ProviderEntityList } from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import type { GoogleCalendarListEntry } from '../../../src/modules/calendars/google-calendar.mapper';
import { createGoogleTestApp, GRACE, providedPath } from '../../support/google-test-app';

const CALENDAR = 'calendar.calendar';
const calendars = providedPath(CALENDAR);
const MAIN = 'ada@gmail.com';
const WORK = 'work@group.calendar.google.com';
const HOLIDAYS = 'fr.french#holiday@group.v.calendar.google.com';

const calendarList = (): GoogleCalendarListEntry[] => [
  { id: MAIN, summary: 'Ada', backgroundColor: '#3f51b5', accessRole: 'owner', primary: true },
  { id: WORK, summary: 'Work', backgroundColor: '#d50000', accessRole: 'owner' },
  { id: HOLIDAYS, summary: 'Holidays in France', backgroundColor: '#0b8043', accessRole: 'reader' },
];

const setup = () => createGoogleTestApp({ google: { calendars: calendarList() } });

describe('Google calendars, provided as calendar.calendar', () => {
  it("lists the account's calendar list, read-only ones included, in the nearest palette colours", async () => {
    const test = setup();

    const response = await test.asCore(calendars, { permission: 'calendar.calendar:read' });

    const { entities } = (await response.json()) as ProviderEntityList;
    expect(entities.map(({ id, parentId, data }) => ({ id, parentId, data }))).toEqual([
      { id: MAIN, parentId: null, data: { name: 'Ada', color: 'blue', invites: 'source' } },
      { id: WORK, parentId: null, data: { name: 'Work', color: 'coral', invites: 'source' } },
      {
        id: HOLIDAYS,
        parentId: null,
        data: { name: 'Holidays in France', color: 'mint', invites: 'none' },
      },
    ]);
    expect(entities.map(({ writable }) => writable)).toEqual([undefined, undefined, false]);
    for (const { data } of entities) expect(CalendarSchema.parse(data)).toEqual(data);
    expect(entities[0]?.url).toBe('https://calendar.google.com/calendar/r?cid=ada%40gmail.com');
  });

  it('lists and reads only the shared calendar within a share', async () => {
    const test = setup();
    const within = { type: CALENDAR, id: WORK };

    const list = await test.asCore(calendars, {
      permission: 'calendar.calendar:read',
      actorId: GRACE,
      within,
    });
    expect(((await list.json()) as ProviderEntityList).entities.map(({ id }) => id)).toEqual([
      WORK,
    ]);
    const other = await test.asCore(providedPath(CALENDAR, MAIN), {
      permission: 'calendar.calendar:read',
      actorId: GRACE,
      within,
    });
    expect(other.status).toBe(404);
  });

  it('creates a calendar at Google, in the colour asked', async () => {
    const test = setup();

    const created = await test.asCore(calendars, {
      permission: 'calendar.calendar:write',
      method: 'POST',
      body: { name: 'Climbing', color: 'peach' },
    });

    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      id: 'new1@group.calendar.google.com',
      data: { name: 'Climbing', color: 'peach' },
    });
    const [insert, recolor] = test.google.requests;
    expect(insert).toMatchObject({
      method: 'POST',
      path: '/calendar/v3/calendars',
      body: { summary: 'Climbing' },
    });
    expect(recolor).toMatchObject({
      method: 'PATCH',
      path: '/calendar/v3/users/me/calendarList/new1@group.calendar.google.com',
      body: { backgroundColor: '#ff7537', foregroundColor: '#000000' },
    });
    expect(recolor?.query.get('colorRgbFormat')).toBe('true');
  });

  it('renames and recolours its own calendar, and only recolours one it does not own', async () => {
    const test = setup();

    const renamed = await test.asCore(providedPath(CALENDAR, WORK), {
      permission: 'calendar.calendar:write',
      method: 'PATCH',
      body: { name: 'Office', color: 'lilac' },
    });
    expect(((await renamed.json()) as ProviderEntity).data).toMatchObject({
      name: 'Office',
      color: 'lilac',
    });
    expect(test.google.requests).toContainEqual(
      expect.objectContaining({
        method: 'PATCH',
        path: `/calendar/v3/calendars/${WORK}`,
        body: { summary: 'Office' },
      }),
    );

    const recoloured = await test.asCore(providedPath(CALENDAR, HOLIDAYS), {
      permission: 'calendar.calendar:write',
      method: 'PATCH',
      body: { name: 'Holidays in France', color: 'butter' },
    });
    expect(((await recoloured.json()) as ProviderEntity).data).toMatchObject({ color: 'butter' });

    const refused = await test.asCore(providedPath(CALENDAR, HOLIDAYS), {
      permission: 'calendar.calendar:write',
      method: 'PATCH',
      body: { name: 'Days off', color: 'butter' },
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: { message: 'Only its owner at Google can rename “Holidays in France”.' },
    });
  });

  it('deletes its own calendar, removes one it does not own from its list, and keeps the main one', async () => {
    const test = setup();
    const remove = (calendarId: string) =>
      test.asCore(providedPath(CALENDAR, calendarId), {
        permission: 'calendar.calendar:write',
        method: 'DELETE',
      });

    expect((await remove(MAIN)).status).toBe(409);
    expect((await remove(WORK)).status).toBe(204);
    expect((await remove(HOLIDAYS)).status).toBe(204);

    const deletions = test.google.requests.filter(({ method }) => method === 'DELETE');
    expect(deletions.map(({ path }) => path)).toEqual([
      `/calendar/v3/calendars/${WORK}`,
      `/calendar/v3/users/me/calendarList/${HOLIDAYS}`,
    ]);
    expect(test.google.data.calendars.map(({ id }) => id)).toEqual([MAIN]);
  });

  it('has no calendars without a Google account, and creates none', async () => {
    const test = setup();

    const list = await test.asCore(calendars, {
      ownerId: GRACE,
      permission: 'calendar.calendar:read',
    });
    expect(((await list.json()) as ProviderEntityList).entities).toEqual([]);
    const created = await test.asCore(calendars, {
      ownerId: GRACE,
      permission: 'calendar.calendar:write',
      method: 'POST',
      body: { name: 'Climbing', color: 'peach' },
    });
    expect(created.status).toBe(409);
  });
});
