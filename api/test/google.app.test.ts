import {
  APP_PROTOCOL_PATHS,
  type AppManifest,
  SECURITY_EVENT_CONTENT_TYPE,
  SECURITY_EVENTS,
} from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import { GOOGLE_PATHS } from '../src/google.paths';
import { ADA, CORE_URL, createGoogleTestApp, GRACE, PUBLIC_URL } from './support/google-test-app';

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
      'mail.invitation',
    ]);
    expect(Object.keys(manifest.handles?.['mail.invitation'] ?? {})).toEqual([
      'look',
      'accept',
      'tentative',
      'decline',
    ]);
    expect(manifest.provides).toEqual({
      'contacts.contact': {
        operations: [...STANDARD_OPERATIONS, 'star'],
        tools: ['add', 'change', 'favorite', 'remove'],
      },
      'calendar.calendar': { operations: STANDARD_OPERATIONS, tools: ['create'] },
      'calendar.event': {
        operations: [
          ...STANDARD_OPERATIONS,
          'trash',
          'restore',
          'delete-occurrence',
          'update-occurrence',
          'restore-occurrence',
          'respond',
        ],
        tools: ['schedule', 'reschedule', 'edit', 'cancel', 'restore', 'respond'],
      },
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
        tools: [
          'create_folder',
          'gather',
          'place',
          'rename',
          'copy',
          'upload',
          'trash',
          'restore',
          'delete',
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
      'mail.invitation:read',
      'mail.invitation:respond',
    ]);
  });

  it('is Google, a source without a page, and each service where it provides it', async () => {
    const { app } = createGoogleTestApp();
    const manifest = (await (await app.request(APP_PROTOCOL_PATHS.manifest)).json()) as AppManifest;

    expect(manifest.name).toBe('Google');
    expect(manifest.listed).toBe(false);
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

describe('opening the bridge', () => {
  it('leads to its page in the core’s Settings', async () => {
    const { app } = createGoogleTestApp();

    const response = await app.request('/');

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${CORE_URL}/settings/sources/google`);
  });

  it('leads to its enrollment while the core doesn’t know it', async () => {
    const test = createGoogleTestApp();
    test.core.revoke();

    const location = new URL((await test.app.request('/')).headers.get('location') ?? '');

    expect(location.origin + location.pathname).toBe(`${CORE_URL}/settings/admin/apps`);
    expect(location.searchParams.get('enroll')).toBe(PUBLIC_URL);
  });
});

describe('linking a Google account', () => {
  it('cannot link anything without a Google client', async () => {
    const test = createGoogleTestApp({ configured: false });
    const response = await test.app.request(GOOGLE_PATHS.connect, {
      headers: { cookie: test.signedIn(GRACE) },
    });
    expect(response.status).toBe(409);
  });

  it("says Google can't be reached when linking from behind an unused proxy", async () => {
    const test = createGoogleTestApp();
    test.google.becomeUnreachable();

    const response = await test.app.request(GOOGLE_PATHS.connect, {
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
