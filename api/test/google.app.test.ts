import {
  APP_PROTOCOL_PATHS,
  type AppManifest,
  SECURITY_EVENT_CONTENT_TYPE,
  SECURITY_EVENTS,
} from '@ismou-workspace/contracts';
import { GOOGLE_API_PATHS, type GoogleConnection } from '@ismou-workspace/google-contracts';
import { describe, expect, it } from 'vitest';
import { SCOPE_BEFORE_DRIVE } from '../src/modules/connections/google-scopes';
import { ADA, createGoogleTestApp, GRACE } from './support/google-test-app';

const STANDARD_OPERATIONS = ['list', 'read', 'create', 'update', 'delete'];

describe('the Google Bridge', () => {
  it('declares the types it provides, every standard operation of them, and never shares', async () => {
    const { app } = createGoogleTestApp();
    const manifest = (await (await app.request(APP_PROTOCOL_PATHS.manifest)).json()) as AppManifest;

    expect(manifest.id).toBe('google');
    expect(manifest.types.map(({ id }) => id)).toEqual([
      'contacts.contact',
      'calendar.calendar',
      'calendar.event',
      'drive.item',
    ]);
    expect(manifest.provides).toEqual({
      'contacts.contact': { operations: STANDARD_OPERATIONS },
      'calendar.calendar': { operations: STANDARD_OPERATIONS },
      'calendar.event': { operations: STANDARD_OPERATIONS },
      'drive.item': {
        operations: [
          ...STANDARD_OPERATIONS,
          'content',
          'thumbnail',
          'ancestors',
          'trash',
          'restore',
          'replace-content',
          'copy',
        ],
      },
    });
    expect(manifest.permissions).toEqual([
      'account:read',
      'contacts.contact:read',
      'contacts.contact:write',
      'calendar.calendar:read',
      'calendar.calendar:write',
      'calendar.event:read',
      'calendar.event:write',
      'drive.item:read',
      'drive.item:write',
    ]);
  });

  it('shows as Google Bridge in the app switcher, and as each service where it provides it', async () => {
    const { app } = createGoogleTestApp();
    const manifest = (await (await app.request(APP_PROTOCOL_PATHS.manifest)).json()) as AppManifest;

    expect(manifest.name).toBe('Google Bridge');
    expect(manifest.providers).toEqual({
      'contacts.contact': { name: 'Google Contacts', icon: '/icons/google-contacts.svg' },
      'calendar.calendar': { name: 'Google Calendar', icon: '/icons/google-calendar.svg' },
      'calendar.event': { name: 'Google Calendar', icon: '/icons/google-calendar.svg' },
      'drive.item': { name: 'Google Drive', icon: '/icons/google-drive.svg' },
    });
    for (const { icon } of Object.values(manifest.providers ?? {})) {
      const response = await app.request(icon ?? '');
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('image/svg+xml');
      // Revalidated on each use: a release's new logo shows at once.
      expect(response.headers.get('cache-control')).toBe('public, no-cache');
      expect(response.headers.get('etag')).toBeTruthy();
      expect(await response.text()).toMatch(/^<svg /);
    }
    expect((await app.request('/icons/other.svg')).status).toBe(404);
  });

  it("forgets a deleted account's Google account, and lets Google forget the bridge", async () => {
    const test = createGoogleTestApp();

    const response = await test.app.request(APP_PROTOCOL_PATHS.events, {
      method: 'POST',
      headers: { 'content-type': SECURITY_EVENT_CONTENT_TYPE },
      body: await test.core.securityEvent(SECURITY_EVENTS.accountDeleted, ADA),
    });

    expect(response.status).toBe(202);
    expect(test.connections.find(ADA)).toBeUndefined();
    expect(test.google.revoked).toEqual(['refresh']);
  });
});

describe('linking a Google account', () => {
  it('tells the signed-in account whether it linked one', async () => {
    const test = createGoogleTestApp();
    const status = async (accountId: string) =>
      (await (
        await test.app.request(GOOGLE_API_PATHS.connection, {
          headers: { cookie: test.signedIn(accountId) },
        })
      ).json()) as GoogleConnection;

    expect(await status(ADA)).toEqual({
      configured: true,
      googleEmail: 'ada@gmail.com',
      connectedAt: new Date(0).toISOString(),
      missingServices: [],
      services: { contacts: true, calendar: true, drive: true },
    });
    expect(await status(GRACE)).toEqual({
      configured: true,
      googleEmail: null,
      connectedAt: null,
      missingServices: [],
      services: { contacts: true, calendar: true, drive: true },
    });
  });

  it('tells what a link made before the bridge reached Google Drive misses', async () => {
    const test = createGoogleTestApp();
    const link = test.connections.find(ADA);
    if (link) test.connections.replace({ ...link, scope: SCOPE_BEFORE_DRIVE });

    const response = await test.app.request(GOOGLE_API_PATHS.connection, {
      headers: { cookie: test.signedIn(ADA) },
    });

    expect(((await response.json()) as GoogleConnection).missingServices).toEqual(['drive']);
  });

  it('cannot link anything without a Google client', async () => {
    const test = createGoogleTestApp({ configured: false });
    const response = await test.app.request(GOOGLE_API_PATHS.connect, {
      headers: { cookie: test.signedIn(GRACE) },
    });
    expect(response.status).toBe(409);
  });

  it("says Google can't be reached when linking from behind an unused proxy", async () => {
    const test = createGoogleTestApp();
    test.google.becomeUnreachable();

    const response = await test.app.request(GOOGLE_API_PATHS.connect, {
      headers: { cookie: test.signedIn(GRACE) },
    });

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: {
        message:
          "Google can't be reached: Connect Timeout Error (attempted address: accounts.google.com:443, timeout: 10000ms).",
      },
    });
  });
});
