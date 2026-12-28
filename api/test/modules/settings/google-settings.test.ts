import {
  type SettingsBlock,
  type SettingsPage,
  SettingsPageSchema,
} from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import { GOOGLE_PATHS } from '../../../src/google.paths';
import {
  ADA,
  CORE_URL,
  createGoogleTestApp,
  GRACE,
  PUBLIC_URL,
} from '../../support/google-test-app';

const notices = (page: SettingsPage) =>
  page.blocks.flatMap((block) => (block.block === 'notice' ? [block.title] : []));

const block = <Kind extends SettingsBlock['block']>(page: SettingsPage, kind: Kind) =>
  page.blocks.find(
    (found): found is Extract<SettingsBlock, { block: Kind }> => found.block === kind,
  );

const services = (page: SettingsPage) => block(page, 'list')?.items ?? [];

const google = {
  people: [{ resourceName: 'people/c1', names: [{ givenName: 'Grace' }] }],
  calendars: [{ id: 'ada@gmail.com', accessRole: 'owner' as const, primary: true }],
};

describe('the account’s page', () => {
  it('shows what is connected, with what Google holds', async () => {
    const test = createGoogleTestApp({ google });

    const page = await test.settingsPage();

    expect(SettingsPageSchema.safeParse(page).success).toBe(true);
    expect(notices(page)).toEqual([]);
    expect(services(page).map(({ id, description, field }) => [id, description, field])).toEqual([
      ['contacts', '1 contact', expect.objectContaining({ kind: 'toggle', value: true })],
      ['calendar', '1 calendar', expect.objectContaining({ kind: 'toggle', value: true })],
      ['drive', expect.any(String), expect.objectContaining({ kind: 'toggle', value: true })],
    ]);
    expect(JSON.stringify(page)).toContain('ada@gmail.com');
    expect(await test.overview()).toMatchObject({
      summary: 'ada@gmail.com · Connected',
      entries: expect.arrayContaining([
        { label: 'Google', page: 'main', keywords: ['source'] },
        { label: 'Contacts', page: 'main', field: 'contacts' },
      ]),
    });
    expect((await test.overview()).attention).toBeUndefined();
  });

  it('speaks French', async () => {
    const test = createGoogleTestApp({ google });

    const page = await test.settingsPage({ locale: 'fr' });

    expect(services(page).map(({ title }) => title)).toEqual(['Contacts', 'Agendas', 'Fichiers']);
    expect(JSON.stringify(page)).toContain('Relié depuis le');
  });

  it('leaves out a count Google fails to give', async () => {
    const test = createGoogleTestApp();
    test.google.becomeUnreachable();

    const page = await test.settingsPage();

    expect(services(page).map(({ description }) => description)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(notices(page)).toEqual(['Google isn’t responding']);
    expect(page.refreshAfter).toBe(30);
    expect((await test.overview()).attention).toEqual({ tone: 'danger', label: 'Not responding' });
  });

  it('offers to connect when not linked', async () => {
    const test = createGoogleTestApp();

    const page = await test.settingsPage({ accountId: GRACE });

    expect(block(page, 'section')?.actions).toEqual([{ id: 'connect', label: 'Connect Google' }]);
    expect((await test.overview({ accountId: GRACE })).entries).toEqual([
      { label: 'Google', page: 'main', keywords: ['source-add'] },
    ]);
    const answer = await test.act('connect', { accountId: GRACE });
    expect(await answer.json()).toEqual({
      open: '/api/platform/sign-in?return_to=%2Fapi%2Fgoogle%2Fconnect',
    });
  });

  it('asks an administrator for a client id, and offers it to them alone', async () => {
    const test = createGoogleTestApp({ configured: false });

    const member = await test.settingsPage({ accountId: GRACE });
    const administrator = await test.settingsPage({ accountId: ADA, administrator: true });

    expect(notices(member)).toEqual(['Google isn’t set up on your server']);
    expect(block(member, 'notice')?.action).toBeUndefined();
    expect(block(administrator, 'notice')?.action).toMatchObject({ id: 'set-up' });
    expect(await (await test.act('set-up')).json()).toEqual({ open: GOOGLE_PATHS.setUp });
    const response = await test.app.request(GOOGLE_PATHS.setUp);
    expect(response.headers.get('location')).toBe(`${CORE_URL}/settings/admin/services/google`);
    expect((await test.overview({ accountId: GRACE })).attention?.label).toBe('Not set up');
  });

  it('says what Google didn’t allow, and offers to allow it', async () => {
    const test = createGoogleTestApp();
    const link = test.connections.find(ADA);
    if (link) test.connections.replace({ ...link, scope: 'openid email' });

    const page = await test.settingsPage();

    expect(block(page, 'notice')?.text).toBe(
      'Ismou can no longer read these from Google: contacts, calendars, and files.',
    );
    expect(services(page)[0]?.field).toMatchObject({
      value: false,
      disabled: 'Google doesn’t allow it yet.',
    });
    expect((await test.overview()).attention?.label).toBe('Permission needed');
  });

  it.each([
    ['link-expired', 'That took too long'],
    ['link-refused', 'Google wasn’t connected'],
    ['link-failed', 'Google couldn’t be connected'],
  ])('says why linking failed: %s', async (of, title) => {
    const test = createGoogleTestApp();

    expect(notices(await test.settingsPage({ accountId: GRACE, of }))).toEqual([title]);
  });

  it('shows no notice for a reason it doesn’t know', async () => {
    const test = createGoogleTestApp();

    for (const of of ['constructor', 'other']) {
      expect(notices(await test.settingsPage({ accountId: GRACE, of }))).toEqual([]);
    }
  });

  it('removes Google on demand', async () => {
    const test = createGoogleTestApp();

    const answer = await test.act('disconnect');

    expect(await answer.json()).toEqual({
      message: 'Google removed. Nothing was deleted from it.',
    });
    expect(test.connections.find(ADA)).toBeUndefined();
    expect(test.google.revoked).toEqual(['refresh']);
  });
});

describe('the administrator’s page', () => {
  const admin = { scope: 'administration' as const, accountId: GRACE };
  const field = (page: SettingsPage, id: string) =>
    page.blocks
      .flatMap((found) => (found.block === 'section' ? (found.fields ?? []) : []))
      .find((found) => found.id === id);

  it('says nobody can connect without a client, and where Google sends back', async () => {
    const test = createGoogleTestApp({ configured: false });

    const page = await test.settingsPage(admin);

    expect(notices(page)).toEqual(['Nobody can connect Google yet']);
    expect(field(page, 'redirect-uri')).toMatchObject({
      value: `${PUBLIC_URL}${GOOGLE_PATHS.callback}`,
      copyable: true,
    });
  });

  it('keeps a client, showing only the end of its secret', async () => {
    const test = createGoogleTestApp({ configured: false });

    const saved = await test.act('set-client', {
      ...admin,
      input: {
        'client-id': 'id.apps.googleusercontent.com',
        'client-secret': 'GOCSPX-secret-wxyz',
      },
    });
    const page = await test.settingsPage(admin);

    expect(saved.status).toBe(200);
    expect(field(page, 'client-secret-kept')).toMatchObject({ value: 'Ends in wxyz' });
    expect(JSON.stringify(page)).not.toContain('GOCSPX');
  });

  it('refuses a client id with other characters, and a first client without a secret', async () => {
    const test = createGoogleTestApp({ configured: false });

    const bad = await test.act('set-client', {
      ...admin,
      input: { 'client-id': 'a b', 'client-secret': 'long enough' },
    });
    const bare = await test.act('set-client', { ...admin, input: { 'client-id': 'fine' } });

    expect(bad.status).toBe(422);
    expect(await bad.text()).toContain('Use only letters');
    expect(bare.status).toBe(422);
  });

  it('asks before another client id ends every link', async () => {
    const test = createGoogleTestApp();
    const input = { 'client-id': 'another', 'client-secret': 'another-secret' };

    const first = await test.act('set-client', { ...admin, input });

    expect(first.status).toBe(422);
    expect(await first.text()).toContain('Everyone will need to connect Google again.');
    expect(test.connections.find(ADA)).toBeDefined();

    const second = await test.act('set-client', {
      ...admin,
      input: { ...input, 'end-links': true },
    });
    expect(second.status).toBe(200);
    expect(test.connections.find(ADA)).toBeUndefined();
  });

  it('keeps links when only the secret changes', async () => {
    const test = createGoogleTestApp();

    const saved = await test.act('set-client', {
      ...admin,
      input: { 'client-id': 'client', 'client-secret': 'renewed-secret' },
    });

    expect(saved.status).toBe(200);
    expect(test.connections.find(ADA)).toBeDefined();
  });

  it('removes the client, and every link with it', async () => {
    const test = createGoogleTestApp();

    await test.act('remove-client', admin);

    expect(test.connections.find(ADA)).toBeUndefined();
    expect(notices(await test.settingsPage(admin))).toEqual(['Nobody can connect Google yet']);
  });
});

describe('coming back from Google', () => {
  const page = (of: string) => `${CORE_URL}/settings/sources/google?of=${of}`;

  it('says a link unknown, or started without a session, took too long', async () => {
    const test = createGoogleTestApp();
    const response = await test.app.request(`${GOOGLE_PATHS.callback}?code=x&state=y`, {
      headers: { cookie: test.signedIn(GRACE) },
    });

    expect(response.headers.get('location')).toBe(page('link-expired'));
    const signedOut = await test.app.request(`${GOOGLE_PATHS.callback}?code=x&state=y`);
    expect(signedOut.headers.get('location')).toBe(page('link-expired'));
  });

  it('says an answer of Google refused', async () => {
    const test = createGoogleTestApp();
    const response = await test.app.request(
      `${GOOGLE_PATHS.callback}?error=access_denied&state=y`,
      {
        headers: { cookie: test.signedIn(GRACE) },
      },
    );

    expect(response.headers.get('location')).toBe(page('link-refused'));
  });
});
