import type { ProviderEntityList } from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import type { GoogleService } from '../../../src/modules/connections/google-services';
import { ADA, createGoogleTestApp, GRACE, providedPath } from '../../support/google-test-app';

const people = [{ resourceName: 'people/c1', names: [{ givenName: 'Grace' }] }];

function setup() {
  const test = createGoogleTestApp({ google: { people } });
  const turn = (service: GoogleService, enabled: boolean) => test.turn(service, enabled);
  const listContacts = async (ownerId = ADA) =>
    (await (
      await test.asCore(providedPath('contacts.contact'), {
        permission: 'contacts.contact:read',
        ownerId,
      })
    ).json()) as ProviderEntityList;
  return { ...test, turn, listContacts };
}

const WITHOUT_DRIVE =
  'openid email https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/calendar';

describe('turning the services of a link on and off', () => {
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
    expect(await read.text()).toContain('Turned off in Google’s settings.');
  });

  it('offers nothing without a link, or without the scope Google granted', async () => {
    const test = setup();
    expect((await test.listContacts(GRACE)).active).toBe(false);

    const link = test.connections.find(ADA);
    if (link) test.connections.replace({ ...link, scope: WITHOUT_DRIVE });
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
