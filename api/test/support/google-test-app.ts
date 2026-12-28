import { resolve } from 'node:path';
import { createTestAppSession, createTestCore } from '@ismou-workspace/app-server/testing';
import {
  APP_PROTOCOL_PATHS,
  type EntityPointer,
  fillPath,
  type Locale,
  type SettingsOverview,
  type SettingsPage,
  type SettingsScope,
  type SettingsValues,
  type TypePermission,
} from '@ismou-workspace/contracts';
import { createSecretBox, IN_MEMORY_DATABASE, loadSecretKey } from '@ismou-workspace/server-kit';
import type { Hono } from 'hono';
import { openGoogleDatabase } from '../../src/database/google-database';
import { createGoogleApp, googlePlatformConfig } from '../../src/google.app';
import { loadGoogleConfig } from '../../src/google.config';
import { createGoogleClientRepository } from '../../src/modules/client/google-client.repository';
import { createGoogleConnectionRepository } from '../../src/modules/connections/google-connection.repository';
import { GOOGLE_SCOPE } from '../../src/modules/connections/google-scopes';
import { createFakeGoogle, type FakeGoogleData } from './fake-google';

export const PUBLIC_URL = 'http://localhost:4400';
export const CORE_URL = 'http://localhost:4000';
/** Linked her Google account (`ada@gmail.com`). */
export const ADA = '0a7d3c52-6f1e-4b8a-9c2d-1e4f5a6b7c8d';
/** Linked none. */
export const GRACE = '5b9e1f37-2c4d-4e6f-8a1b-3c5d7e9f0a2b';

/** The path of every entity of a type, or of one, at the bridge as a provider. */
export const providedPath = (type: string, entityId?: string) =>
  entityId === undefined
    ? fillPath(APP_PROTOCOL_PATHS.providedEntities, { type })
    : fillPath(APP_PROTOCOL_PATHS.providedEntity, { type, entityId });

export interface ProviderRequest {
  permission: TypePermission;
  ownerId?: string;
  actorId?: string;
  within?: EntityPointer;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface SettingsRequest {
  scope?: SettingsScope;
  accountId?: string;
  /** The account administers the platform's apps. */
  administrator?: boolean;
  locale?: Locale;
  of?: string;
  method?: string;
  body?: unknown;
}

/** The bridge with Ada's Google in memory, a test core, and Grace without Google. */
export function createGoogleTestApp({
  configured = true,
  google: data = {},
  routes,
}: {
  /** What the core answers besides (entities of other apps). */
  routes?: Hono;
  configured?: boolean;
  google?: Partial<FakeGoogleData>;
} = {}) {
  const { database } = openGoogleDatabase({
    databasePath: IN_MEMORY_DATABASE,
    migrationsFolder: resolve(import.meta.dirname, '../../drizzle'),
  });
  const config = loadGoogleConfig({ PUBLIC_URL, CORE_URL });
  const core = createTestCore({ coreUrl: CORE_URL, appId: 'google', ...(routes && { routes }) });
  const google = createFakeGoogle({ people: [], calendars: [], events: {}, files: [], ...data });
  const secrets = createSecretBox(loadSecretKey({ databasePath: IN_MEMORY_DATABASE }));
  const app = createGoogleApp({
    database,
    config,
    secrets,
    fetch: core.fetch,
    googleFetch: google.fetch,
  });
  if (configured) {
    createGoogleClientRepository(database, secrets).replace({
      clientId: 'client',
      clientSecret: 'secret-a1b2',
      updatedBy: ADA,
      updatedAt: new Date(0),
    });
  }
  const connections = createGoogleConnectionRepository(database, secrets);
  connections.replace({
    accountId: ADA,
    googleEmail: 'ada@gmail.com',
    refreshToken: 'refresh',
    accessToken: 'google-token',
    accessTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    connectedAt: new Date(0),
    scope: GOOGLE_SCOPE,
  });

  /** A call of the core to the bridge as a provider, for Ada unless told otherwise. */
  async function asCore(
    path: string,
    { permission, ownerId = ADA, actorId, within, method = 'GET', body, headers }: ProviderRequest,
  ) {
    const token = await core.providerToken({ ownerId, actorId, permission, within });
    // A form goes as multipart (its boundary set by `fetch`), anything else as JSON.
    const form = body instanceof FormData;
    return app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...headers,
        ...(body !== undefined && !form && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: form ? body : JSON.stringify(body) }),
    });
  }

  const signedIn = (accountId: string, { administrator = false } = {}) =>
    createTestAppSession({
      database,
      administrator,
      config: googlePlatformConfig(config),
      account: {
        id: accountId,
        email: 'someone@example.com',
        name: 'Someone',
        avatar: { kind: 'generated', seed: '7b6e2d1c-3f4a-4b5c-8d9e-0a1b2c3d4e5f' },
      },
      permissions: ['account:read'],
    });

  /** A call of the core about the bridge's settings. */
  async function settings(
    path: string,
    {
      scope = 'account',
      accountId = ADA,
      administrator,
      locale = 'en',
      of,
      method = 'GET',
      body,
    }: SettingsRequest = {},
  ) {
    const token = await core.settingsToken({ accountId, scope, administrator });
    const query = new URLSearchParams({ locale, ...(of && { of }) });
    return app.request(`${fillPath(path, { scope, page: 'main' })}?${query}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  const settingsPage = async (request?: SettingsRequest) =>
    (await (await settings(APP_PROTOCOL_PATHS.settingsPage, request)).json()) as SettingsPage;
  const overview = async (request?: SettingsRequest) =>
    (await (
      await settings(APP_PROTOCOL_PATHS.settingsOverview, request)
    ).json()) as SettingsOverview;
  /** Runs an action: what it answered. */
  const act = (action: string, request: SettingsRequest & { input?: SettingsValues } = {}) =>
    settings(APP_PROTOCOL_PATHS.settingsAction.replace(':action', action), {
      ...request,
      method: 'POST',
      body: { input: request.input ?? {} },
    });
  const turn = (service: string, enabled: boolean, accountId = ADA) =>
    settings(APP_PROTOCOL_PATHS.settingsPage, {
      accountId,
      method: 'PATCH',
      body: { in: { list: 'services', item: service }, values: { [service]: enabled } },
    });

  return {
    app,
    core,
    google,
    database,
    secrets,
    connections,
    asCore,
    signedIn,
    settingsPage,
    overview,
    act,
    turn,
  };
}
