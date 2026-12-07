import { fillPath, type ProviderEntityList } from '@ismou-workspace/contracts';
import {
  GOOGLE_API_PATHS,
  type GoogleConnection,
  type GoogleService,
} from '@ismou-workspace/google-contracts';
import { describe, expect, it } from 'vitest';
import { SCOPE_BEFORE_DRIVE } from '../../../src/modules/connections/google-scopes';
import { ADA, createGoogleTestApp, GRACE, providedPath } from '../../support/google-test-app';

const people = [{ resourceName: 'people/c1', names: [{ givenName: 'Grace' }] }];

function setup() {
  const test = createGoogleTestApp({ google: { people } });
  const turn = (service: GoogleService, enabled: boolean, accountId = ADA) =>
    test.app.request(fillPath(GOOGLE_API_PATHS.connectionService, { service }), {
      method: 'PUT',
      headers: {
        cookie: test.signedIn(accountId),
        'content-type': 'application/json',
        origin: 'http://localhost:4400',
      },
      body: JSON.stringify({ enabled }),
    });
  const listContacts = async (ownerId = ADA) =>
    (await (
      await test.asCore(providedPath('contacts.contact'), {
        permission: 'contacts.contact:read',
        ownerId,
      })
    ).json()) as ProviderEntityList;
  return { ...test, turn, listContacts };
}

describe('turning the services of a link on and off', () => {
  it('turns one service off, and on again, for the account alone', async () => {
    const test = setup();

    const off = await test.turn('contacts', false);

    expect(off.status).toBe(200);
    expect(((await off.json()) as GoogleConnection).services).toEqual({
      contacts: false,
      calendar: true,
      drive: true,
    });
    const on = await test.turn('contacts', true);
    expect(((await on.json()) as GoogleConnection).services.contacts).toBe(true);
  });

  it('needs a link, and a service it knows', async () => {
    const test = setup();

    expect((await test.turn('drive', false, GRACE)).status).toBe(409);
    const unknown = await test.app.request(
      fillPath(GOOGLE_API_PATHS.connectionService, { service: 'photos' }),
      {
        method: 'PUT',
        headers: {
          cookie: test.signedIn(ADA),
          'content-type': 'application/json',
          origin: 'http://localhost:4400',
        },
        body: JSON.stringify({ enabled: false }),
      },
    );
    expect(unknown.status).toBe(400);
  });

  it('lists nothing of a service turned off, and says it offers nothing', async () => {
    const test = setup();
    expect((await test.listContacts()).entities).toHaveLength(1);
    expect((await test.listContacts()).active).toBeUndefined();

    await test.turn('contacts', false);

    expect(await test.listContacts()).toEqual({ entities: [], active: false });
  });

  it('answers 409 for an entity of a service turned off, never 404: its shares stay', async () => {
    const test = setup();
    await test.turn('contacts', false);

    const read = await test.asCore(providedPath('contacts.contact', 'c1'), {
      permission: 'contacts.contact:read',
    });

    expect(read.status).toBe(409);
    expect(await read.text()).toContain('Turned off in the Google Bridge.');
  });

  it('offers nothing without a link, or without the scope Google granted', async () => {
    const test = setup();
    expect((await test.listContacts(GRACE)).active).toBe(false);

    const link = test.connections.find(ADA);
    if (link) test.connections.replace({ ...link, scope: SCOPE_BEFORE_DRIVE });
    const drive = (await (
      await test.asCore(providedPath('drive.item'), { permission: 'drive.item:read' })
    ).json()) as ProviderEntityList;
    expect(drive.active).toBe(false);
    expect((await test.listContacts()).active).toBeUndefined();
  });

  it('keeps the services turned off when the account links again', async () => {
    const test = setup();
    await test.turn('calendar', false);
    const link = test.connections.find(ADA);
    if (link) {
      const { disabledServices: _kept, ...relinked } = link;
      test.connections.replace({ ...relinked, refreshToken: 'another' });
    }

    expect(test.connections.find(ADA)?.disabledServices).toEqual(['calendar']);
  });
});
