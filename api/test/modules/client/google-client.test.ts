import {
  GOOGLE_API_PATHS,
  type GoogleClientSettings,
  type GoogleConnection,
} from '@ismou-workspace/google-contracts';
import { describe, expect, it } from 'vitest';
import { googleClient } from '../../../src/modules/client/google-client.entity';
import { createGoogleClientRepository } from '../../../src/modules/client/google-client.repository';
import { ADA, createGoogleTestApp, GRACE, PUBLIC_URL } from '../../support/google-test-app';

const REDIRECT_URI = `${PUBLIC_URL}${GOOGLE_API_PATHS.callback}`;

/** The bridge without a Google client, as it starts, and an administrator's calls to it. */
function setup({ configured = false } = {}) {
  const test = createGoogleTestApp({ configured });
  const administrator = test.signedIn(GRACE, { administrator: true });
  const call = (cookie: string, method = 'GET', body?: unknown) =>
    test.app.request(GOOGLE_API_PATHS.client, {
      method,
      headers: {
        cookie,
        origin: PUBLIC_URL,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const settings = async (response: Response) => (await response.json()) as GoogleClientSettings;
  const connection = async () =>
    (await (
      await test.app.request(GOOGLE_API_PATHS.connection, { headers: { cookie: administrator } })
    ).json()) as GoogleConnection;
  return { test, administrator, call, settings, connection };
}

describe("the bridge's client at Google", () => {
  it('has none at first', async () => {
    const { administrator, call, settings, connection } = setup();
    expect(await settings(await call(administrator))).toEqual({
      configured: false,
      clientId: null,
      clientSecretHint: null,
      redirectUri: REDIRECT_URI,
      updatedAt: null,
    });
    expect((await connection()).configured).toBe(false);
  });

  it('is set by an administrator, its secret never shown again', async () => {
    const { administrator, call, settings, connection } = setup();
    const saved = await call(administrator, 'PUT', {
      clientId: 'id.apps.googleusercontent.com',
      clientSecret: 'GOCSPX-very-secret-wxyz',
    });
    expect(saved.status).toBe(200);
    const read = await settings(await call(administrator));
    expect(read).toMatchObject({
      configured: true,
      clientId: 'id.apps.googleusercontent.com',
      clientSecretHint: 'wxyz',
    });
    expect(JSON.stringify(read)).not.toContain('very-secret');
    expect((await connection()).configured).toBe(true);
  });

  it('keeps its secret sealed, and seals the one an earlier version kept in the clear', async () => {
    const { test, administrator, call } = setup();
    await call(administrator, 'PUT', {
      clientId: 'id.apps.googleusercontent.com',
      clientSecret: 'GOCSPX-very-secret-wxyz',
    });
    const stored = () => test.database.select().from(googleClient).get()?.clientSecret;
    expect(stored()).toMatch(/^v1\./);
    expect(stored()).not.toContain('very-secret');

    test.database.update(googleClient).set({ clientSecret: 'GOCSPX-in-the-clear' }).run();
    const clients = createGoogleClientRepository(test.database, test.secrets);
    clients.sealCleartext();
    expect(stored()).toMatch(/^v1\./);
    expect(clients.find()?.clientSecret).toBe('GOCSPX-in-the-clear');
  });

  it('is for administrators only', async () => {
    const { test, call } = setup();
    const member = test.signedIn(ADA);
    expect((await call(member)).status).toBe(403);
    expect((await call(member, 'PUT', { clientId: 'x', clientSecret: 'y' })).status).toBe(403);
    expect((await test.app.request(GOOGLE_API_PATHS.client)).status).toBe(401);
  });

  it('keeps the saved secret when given none, and asks for one at first', async () => {
    const { administrator, call, settings } = setup();
    expect((await call(administrator, 'PUT', { clientId: 'first' })).status).toBe(400);
    await call(administrator, 'PUT', { clientId: 'first', clientSecret: 'secret-1234' });
    await call(administrator, 'PUT', { clientId: 'first' });
    expect((await settings(await call(administrator))).clientSecretHint).toBe('1234');
  });

  it('ends every link to Google when the client changes, but not when only its secret does', async () => {
    const { test, administrator, call } = setup({ configured: true });
    await call(administrator, 'PUT', { clientId: 'client', clientSecret: 'renewed-secret' });
    expect(test.connections.find(ADA)).toBeDefined();

    await call(administrator, 'PUT', { clientId: 'another-client', clientSecret: 'other' });
    expect(test.connections.find(ADA)).toBeUndefined();
  });

  it('is removed, and every link with it', async () => {
    const { test, administrator, call, settings } = setup({ configured: true });
    expect((await call(administrator, 'DELETE')).status).toBe(204);
    expect((await settings(await call(administrator))).configured).toBe(false);
    expect(test.connections.find(ADA)).toBeUndefined();
  });
});
