import { fillPath } from '@ismou-workspace/contracts';
import { GOOGLE_API_PATHS, GOOGLE_SERVICES } from '@ismou-workspace/google-contracts';
import { describe, expect, it } from 'vitest';
import { googleManifest } from '../../../src/google.manifest';
import { GOOGLE_SERVICE_TYPES } from '../../../src/modules/connections/google-connection.changes';
import { ADA, createGoogleTestApp, GRACE, PUBLIC_URL } from '../../support/google-test-app';

/** The account's link changed: its settings page refreshes. */
const link = (accountId: string) => ({ kind: 'topic', accountId, topic: 'connection' });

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

function setup() {
  const test = createGoogleTestApp();
  const request = (path: string, method: string, accountId: string, body?: unknown) =>
    test.app.request(path, {
      method,
      headers: {
        cookie: test.signedIn(accountId, { administrator: accountId === GRACE }),
        origin: PUBLIC_URL,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  return { ...test, request };
}

describe("the link's live updates", () => {
  it('knows the types of each service: every type the bridge provides', () => {
    expect(GOOGLE_SERVICES.flatMap((service) => GOOGLE_SERVICE_TYPES[service]).sort()).toEqual(
      googleManifest.types.map(({ id }) => id).sort(),
    );
  });

  it("reports a service turned off or on: the account's link and that service's lists", async () => {
    const test = setup();

    const turned = await test.request(
      fillPath(GOOGLE_API_PATHS.connectionService, { service: 'calendar' }),
      'PUT',
      ADA,
      { enabled: false },
    );

    expect(turned.status).toBe(200);
    expect(await test.core.changes()).toEqual([
      link(ADA),
      ...lists(ADA, ['calendar.calendar', 'calendar.event']),
    ]);
  });

  it('reports nothing when turning a service of no link', async () => {
    const test = setup();

    const turned = await test.request(
      fillPath(GOOGLE_API_PATHS.connectionService, { service: 'drive' }),
      'PUT',
      GRACE,
      { enabled: false },
    );

    expect(turned.status).toBe(409);
    expect(await test.core.changes()).toEqual([]);
  });

  it("reports a link dropped: the account's link and every list of its", async () => {
    const test = setup();

    expect((await test.request(GOOGLE_API_PATHS.connection, 'DELETE', ADA)).status).toBe(204);

    expect(await test.core.changes()).toEqual([link(ADA), ...lists(ADA, ALL_TYPES)]);
  });

  it('reports the links the client takes with it, to each account whose link it was', async () => {
    const test = setup();

    expect((await test.request(GOOGLE_API_PATHS.client, 'DELETE', GRACE)).status).toBe(204);

    expect(await test.core.changes()).toEqual([link(ADA), ...lists(ADA, ALL_TYPES)]);
  });

  it('reports nothing when only the secret of the client changes', async () => {
    const test = setup();

    const saved = await test.request(GOOGLE_API_PATHS.client, 'PUT', GRACE, {
      clientId: 'client',
      clientSecret: 'renewed-secret',
    });

    expect(saved.status).toBe(200);
    expect(await test.core.changes()).toEqual([]);
  });
});
