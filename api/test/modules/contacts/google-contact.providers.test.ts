import { ContactSchema } from '@ismou-workspace/contacts-contracts';
import type { ProviderEntity, ProviderEntityList, ToolResult } from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import type { GooglePerson } from '../../../src/modules/contacts/google-person.mapper';
import { ADA, createGoogleTestApp, GRACE, providedPath } from '../../support/google-test-app';

const CONTACT = 'contacts.contact';
const contacts = providedPath(CONTACT);

interface Refusal {
  error?: { needs?: string };
}

const people = (): GooglePerson[] => [
  {
    resourceName: 'people/c1',
    names: [{ givenName: 'Grace', familyName: 'Hopper' }],
    metadata: { sources: [{ updateTime: '2026-01-02T03:04:05Z' }] },
  },
  { resourceName: 'people/c2', names: [{ givenName: 'Alan', familyName: 'Turing' }] },
];

describe('Google contacts, provided as contacts.contact', () => {
  it("lists the owner's Google contacts, read at Google with its token", async () => {
    const test = createGoogleTestApp({ google: { people: people() } });

    const response = await test.asCore(`${contacts}?search=grace`, {
      permission: 'contacts.contact:read',
    });

    const { entities } = (await response.json()) as ProviderEntityList;
    expect(entities).toEqual([
      {
        id: 'c1',
        parentId: null,
        url: 'https://contacts.google.com/person/c1',
        createdAt: null,
        updatedAt: '2026-01-02T03:04:05.000Z',
        data: expect.objectContaining({
          firstName: 'Grace',
          lastName: 'Hopper',
          createdBy: { accountId: ADA, appId: 'google' },
        }),
      },
    ]);
    expect(ContactSchema.parse(entities[0]?.data)).toEqual(entities[0]?.data);
    expect(test.google.requests[0]?.authorization).toBe('Bearer google-token');
  });

  it('lists only the shared contact within a share', async () => {
    const test = createGoogleTestApp({ google: { people: people() } });

    const response = await test.asCore(contacts, {
      permission: 'contacts.contact:read',
      actorId: GRACE,
      within: { type: CONTACT, id: 'c2' },
    });

    const { entities } = (await response.json()) as ProviderEntityList;
    expect(entities.map(({ id }) => id)).toEqual(['c2']);
  });

  it('reads nothing outside the shared contact', async () => {
    const test = createGoogleTestApp({ google: { people: people() } });

    const response = await test.asCore(providedPath(CONTACT, 'c1'), {
      permission: 'contacts.contact:read',
      actorId: GRACE,
      within: { type: CONTACT, id: 'c2' },
    });

    expect(response.status).toBe(404);
    expect(test.google.requests).toEqual([]);
  });

  it('creates a contact at Google, refusing an invalid one', async () => {
    const test = createGoogleTestApp();

    const created = await test.asCore(contacts, {
      permission: 'contacts.contact:write',
      method: 'POST',
      body: { firstName: 'Ada', lastName: 'Lovelace', birthday: '1815-12-10' },
    });

    expect(created.status).toBe(201);
    expect(((await created.json()) as ProviderEntity).id).toBe('new1');
    expect(test.google.requests.at(-1)).toMatchObject({
      method: 'POST',
      body: {
        names: [{ givenName: 'Ada', familyName: 'Lovelace' }],
        birthdays: [{ date: { year: 1815, month: 12, day: 10 } }],
      },
    });

    const invalid = await test.asCore(contacts, {
      permission: 'contacts.contact:write',
      method: 'POST',
      body: { lastName: 'Nobody' },
    });
    expect(invalid.status).toBe(400);
  });

  it('updates a contact of the version Google has, and deletes one', async () => {
    const test = createGoogleTestApp({ google: { people: people() } });

    const updated = await test.asCore(providedPath(CONTACT, 'c1'), {
      permission: 'contacts.contact:write',
      method: 'PATCH',
      body: { firstName: 'Grace', lastName: 'Hopper', company: 'Navy' },
    });

    expect(updated.status).toBe(200);
    expect(((await updated.json()) as ProviderEntity).data).toMatchObject({ company: 'Navy' });
    expect(test.google.requests.at(-1)).toMatchObject({
      method: 'PATCH',
      path: '/v1/people/c1:updateContact',
      body: { etag: 'etag-c1', organizations: [{ name: 'Navy' }] },
    });

    const deleted = await test.asCore(providedPath(CONTACT, 'c2'), {
      permission: 'contacts.contact:write',
      method: 'DELETE',
    });
    expect(deleted.status).toBe(204);
    expect(test.google.data.people.map(({ resourceName }) => resourceName)).toEqual(['people/c1']);
  });

  it('has nothing for an account without a Google account, and cannot write there', async () => {
    const test = createGoogleTestApp({ google: { people: people() } });
    const forGrace = { ownerId: GRACE } as const;

    const list = await test.asCore(contacts, { ...forGrace, permission: 'contacts.contact:read' });
    expect(((await list.json()) as ProviderEntityList).entities).toEqual([]);
    const read = await test.asCore(providedPath(CONTACT, 'c1'), {
      ...forGrace,
      permission: 'contacts.contact:read',
    });
    // Never a 404: the core would take the contact for gone and drop its shares.
    expect(read.status).toBe(409);
    const created = await test.asCore(contacts, {
      ...forGrace,
      permission: 'contacts.contact:write',
      method: 'POST',
      body: { firstName: 'Ada' },
    });
    expect(created.status).toBe(409);
    expect(await created.json()).toEqual({
      error: { message: 'Connect Google in Settings first.' },
    });
    expect(test.google.requests).toEqual([]);
  });

  it('keeps the link when Google fails to renew access, and drops it once the grant is over', async () => {
    const test = createGoogleTestApp({ google: { people: people() } });
    const expire = () =>
      test.connections.updateTokens(ADA, 'refresh', {
        accessToken: 'old-token',
        accessTokenExpiresAt: new Date(0),
        refreshToken: 'refresh',
      });
    const read = () =>
      test.asCore(providedPath(CONTACT, 'c1'), { permission: 'contacts.contact:read' });

    expire();
    test.google.refuseRefresh('invalid_client');
    expect((await read()).status).toBe(502);
    expect(test.connections.find(ADA)).toBeDefined();

    test.google.refuseRefresh('invalid_grant');
    expect((await read()).status).toBe(409);
    expect(test.connections.find(ADA)).toBeUndefined();
  });

  it("says Google can't be reached when the network fails", async () => {
    const test = createGoogleTestApp({ google: { people: people() } });
    test.google.becomeUnreachable();

    const response = await test.asCore(contacts, { permission: 'contacts.contact:read' });

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: {
        message:
          "Google can't be reached: Connect Timeout Error (attempted address: people.googleapis.com:443, timeout: 10000ms).",
      },
    });
  });

  it('changes only what a patch names, keeping the rest of the person', async () => {
    const test = createGoogleTestApp({
      google: {
        people: [
          {
            resourceName: 'people/c1',
            names: [{ givenName: 'Grace' }],
            organizations: [{ name: 'Navy' }, { name: 'Univac' }],
            emailAddresses: [{ value: 'g@example.com' }],
          },
        ],
      },
    });

    const updated = await test.asCore(providedPath(CONTACT, 'c1'), {
      permission: 'contacts.contact:write',
      method: 'PATCH',
      body: { jobTitle: 'Admiral' },
    });

    expect(updated.status).toBe(200);
    const patch = test.google.requests.at(-1);
    expect(patch?.query.get('updatePersonFields')).toBe('organizations');
    expect(patch?.body).toEqual({
      etag: 'etag-c1',
      organizations: [{ name: 'Navy', department: '', title: 'Admiral' }, { name: 'Univac' }],
    });
  });

  it('searches every field, names first', async () => {
    const test = createGoogleTestApp({
      google: {
        people: [
          {
            resourceName: 'people/c1',
            names: [{ givenName: 'Alan' }],
            biographies: [{ value: 'Met Grace at the lab' }],
          },
          { resourceName: 'people/c2', names: [{ givenName: 'Grace' }] },
          { resourceName: 'people/c3', names: [{ givenName: 'Ada' }] },
        ],
      },
    });
    const list = async (query: string) =>
      (
        (await (
          await test.asCore(`${contacts}?${query}`, { permission: 'contacts.contact:read' })
        ).json()) as ProviderEntityList
      ).entities.map(({ id }) => id);

    expect(await list('search=grace')).toEqual(['c2', 'c1']);
    expect(await list('limit=2')).toEqual(['c3', 'c1']);
  });

  it('stars for its owner only, who alone reads it', async () => {
    const test = createGoogleTestApp({ google: { people: people() } });
    const star = (actorId: string) =>
      test.asCore(`${providedPath(CONTACT, 'c1')}/operations/star`, {
        permission: 'contacts.contact:read',
        method: 'POST',
        actorId,
        body: { favorite: true },
      });

    expect((await star(GRACE)).status).toBe(403);
    expect((await star(ADA)).status).toBe(204);
    const read = async (actorId: string) =>
      (
        (await (
          await test.asCore(providedPath(CONTACT, 'c1'), {
            permission: 'contacts.contact:read',
            actorId,
          })
        ).json()) as ProviderEntity
      ).data;
    expect(await read(ADA)).toMatchObject({ favorite: true });
    expect(await read(GRACE)).toMatchObject({ favorite: false });
  });

  it('adds, changes and undoes by tools, asking before a deletion', async () => {
    const test = createGoogleTestApp({ google: { people: people() } });
    const run = async (tool: string, call: object) => {
      const response = await test.asCore(`${contacts}/tools/${tool}`, {
        permission: 'contacts.contact:write',
        method: 'POST',
        body: call,
      });
      return { status: response.status, body: (await response.json()) as ToolResult & Refusal };
    };

    const added = await run('add', { input: { firstName: 'Ada', company: 'Lovelace & co' } });
    expect(added.body.undo).toMatchObject({ tool: 'remove', entity: 'new1' });

    const changed = await run('change', { entity: 'c1', input: { nickname: 'Amazing' } });
    expect(changed.body.undo).toEqual({
      tool: 'change',
      entity: 'c1',
      input: { nickname: null },
    });

    const asked = await run('remove', { entity: 'c2', input: {} });
    expect(asked.body.error?.needs).toBe('destroy');
    expect(test.google.data.people).toHaveLength(3);
    await run('remove', { entity: 'c2', input: {}, confirmed: true });
    expect(test.google.data.people).toHaveLength(2);
  });
});
