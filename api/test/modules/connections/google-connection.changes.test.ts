import { describe, expect, it } from 'vitest';
import { googleManifest } from '../../../src/google.manifest';
import { GOOGLE_SERVICE_TYPES } from '../../../src/modules/connections/google-connection.changes';
import { GOOGLE_SERVICES } from '../../../src/modules/connections/google-services';
import { ADA, createGoogleTestApp, GRACE } from '../../support/google-test-app';

/** The account's lists of these types fill or empty. */
const lists = (accountId: string, types: readonly string[]) =>
  types.map((type) => ({
    kind: 'entity',
    type,
    ownerId: accountId,
    id: null,
    change: 'updated',
    ancestors: [],
  }));

const ALL_TYPES = ['contacts.contact', 'calendar.calendar', 'calendar.event', 'drive.item'];

describe("the link's live updates", () => {
  it('knows the types of each service: every type the bridge provides', () => {
    expect(GOOGLE_SERVICES.flatMap((service) => GOOGLE_SERVICE_TYPES[service]).sort()).toEqual(
      googleManifest.types
        .map(({ id }) => id)
        // Handled, not provided.
        .filter((id) => id !== 'mail.invitation')
        .sort(),
    );
  });

  it('empties or fills the lists of a service turned off', async () => {
    const test = createGoogleTestApp();

    expect((await test.turn('calendar', false)).status).toBe(200);

    expect(await test.core.changes()).toEqual(lists(ADA, ['calendar.calendar', 'calendar.event']));
  });

  it('reports nothing when turning a service of no link', async () => {
    const test = createGoogleTestApp();

    expect((await test.turn('drive', false, GRACE)).status).toBeGreaterThanOrEqual(400);

    expect(await test.core.changes()).toEqual([]);
  });

  it('empties every list of a link removed', async () => {
    const test = createGoogleTestApp();

    await test.act('disconnect');

    expect(await test.core.changes()).toEqual(lists(ADA, ALL_TYPES));
  });

  it('empties the lists of the links the client takes with it', async () => {
    const test = createGoogleTestApp();

    await test.act('remove-client', { scope: 'administration', accountId: GRACE });

    expect(await test.core.changes()).toEqual(lists(ADA, ALL_TYPES));
  });
});
