import { resolve } from 'node:path';
import { createSecretBox, IN_MEMORY_DATABASE, loadSecretKey } from '@ismou-workspace/server-kit';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { openGoogleDatabase } from '../../../src/database/google-database';
import { createGoogleConnectionRepository } from '../../../src/modules/connections/google-connection.repository';
import { createGoogleConnectionService } from '../../../src/modules/connections/google-connection.service';
import type {
  GoogleOAuthClient,
  GoogleTokens,
} from '../../../src/modules/connections/google-oauth.client';
import {
  GOOGLE_SCOPE,
  missingServices,
  SCOPE_BEFORE_DRIVE,
} from '../../../src/modules/connections/google-scopes';

const ADA = '0a7d3c52-6f1e-4b8a-9c2d-1e4f5a6b7c8d';

/** A link whose access token expired: the next use refreshes it. */
function setup(refreshAnswer: () => Promise<GoogleTokens | undefined>) {
  const { database } = openGoogleDatabase({
    databasePath: IN_MEMORY_DATABASE,
    migrationsFolder: resolve(import.meta.dirname, '../../../drizzle'),
  });
  const secrets = createSecretBox(loadSecretKey({ databasePath: IN_MEMORY_DATABASE }));
  const connections = createGoogleConnectionRepository(database, secrets);
  const link = (refreshToken: string) =>
    connections.replace({
      accountId: ADA,
      googleEmail: 'ada@gmail.com',
      refreshToken,
      accessToken: `access-of-${refreshToken}`,
      accessTokenExpiresAt: new Date(0),
      connectedAt: new Date(),
      scope: SCOPE_BEFORE_DRIVE,
    });
  link('first-link');
  const oauth = {
    refresh: refreshAnswer,
    completeAuthorization: async () => ({
      googleEmail: 'ada.lovelace@gmail.com',
      refreshToken: 'new-link',
      accessToken: 'access-of-new-link',
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      scope: GOOGLE_SCOPE,
    }),
  } as unknown as GoogleOAuthClient;
  /** The accounts whose link the service reported changed. */
  const changed: string[] = [];
  const service = createGoogleConnectionService({
    connections,
    oauth: () => oauth,
    changes: {
      linkChanged: (accountId) => void changed.push(accountId),
      clientChanged: () => undefined,
    },
  });
  return { database, connections, link, service, changed };
}

describe('Google links', () => {
  it('keeps a link made while the previous one was being renewed', async () => {
    let finish: (tokens: GoogleTokens | undefined) => void = () => undefined;
    const answer = new Promise<GoogleTokens | undefined>((resolve) => {
      finish = resolve;
    });
    const { connections, link, service, changed } = setup(() => answer);

    const renewal = service.accessToken(ADA);
    // Linked again while the old link's renewal is under way, which Google then refuses.
    link('second-link');
    finish(undefined);
    await renewal;

    expect(connections.find(ADA)?.refreshToken).toBe('second-link');
    expect(changed).toEqual([]);
  });

  it('tells a link made', async () => {
    const { connections, service, changed } = setup(async () => undefined);
    connections.createAttempt({
      state: 'state',
      codeVerifier: 'verifier',
      accountId: ADA,
      expiresAt: new Date(Date.now() + 60_000),
    });

    await service.finishLink(ADA, 'state', new URL('http://localhost:4400/api/google/callback'));

    expect(connections.find(ADA)?.googleEmail).toBe('ada.lovelace@gmail.com');
    expect(changed).toEqual([ADA]);
  });

  it('drops a link Google no longer renews, and tells it', async () => {
    const { connections, service, changed } = setup(async () => undefined);

    expect(await service.accessToken(ADA)).toBeUndefined();

    expect(connections.find(ADA)).toBeUndefined();
    expect(changed).toEqual([ADA]);
  });

  it('keeps a new link from the tokens of the old one', async () => {
    let finish: (tokens: GoogleTokens | undefined) => void = () => undefined;
    const answer = new Promise<GoogleTokens | undefined>((resolve) => {
      finish = resolve;
    });
    const { connections, link, service } = setup(() => answer);

    const renewal = service.accessToken(ADA);
    link('second-link');
    finish({
      accessToken: 'renewed-from-first',
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      refreshToken: 'first-link',
    });
    await renewal;

    expect(connections.find(ADA)?.accessToken).toBe('access-of-second-link');
  });

  it('keeps what Google says it granted when it renews access, and what the link had otherwise', async () => {
    const renewed = { accessTokenExpiresAt: new Date(0), refreshToken: 'first-link' };
    let answer: GoogleTokens = { ...renewed, accessToken: 'quiet' };
    const { connections, service } = setup(async () => answer);

    await service.accessToken(ADA);
    expect(connections.find(ADA)?.scope).toBe(SCOPE_BEFORE_DRIVE);

    answer = { ...renewed, accessToken: 'telling', scope: GOOGLE_SCOPE };
    await service.accessToken(ADA);
    expect(connections.find(ADA)?.scope).toBe(GOOGLE_SCOPE);
  });
});

describe('Google scopes', () => {
  it('tells the services a granted scope leaves out', () => {
    expect(missingServices(GOOGLE_SCOPE)).toEqual([]);
    expect(missingServices(SCOPE_BEFORE_DRIVE)).toEqual(['drive']);
    expect(missingServices('openid email')).toEqual(['contacts', 'calendar', 'drive']);
  });

  it('gives the links made before scopes were kept what the bridge asked for then', () => {
    const { database, connections } = setup(async () => undefined);
    // As the previous version wrote it: no scope, its tokens in the clear.
    database.run(
      sql`INSERT INTO google_connections (account_id, google_email, refresh_token, access_token, access_token_expires_at, connected_at)
          VALUES ('older', 'grace@gmail.com', 'r', 'a', 0, 0)`,
    );
    connections.sealCleartext();

    expect(connections.find('older')).toMatchObject({
      refreshToken: 'r',
      accessToken: 'a',
      scope: SCOPE_BEFORE_DRIVE,
    });
  });

  it('keeps the tokens sealed: what its key no longer opens is no link', () => {
    const { database } = setup(async () => undefined);
    const stored = () =>
      database.all<{ refresh_token: string; access_token: string }>(
        sql`SELECT refresh_token, access_token FROM google_connections WHERE account_id = ${ADA}`,
      )[0];

    expect(stored()?.refresh_token).toMatch(/^v1\./);
    expect(stored()?.access_token).toMatch(/^v1\./);
    expect(stored()?.refresh_token).not.toContain('first-link');

    const otherBox = createSecretBox(loadSecretKey({ databasePath: IN_MEMORY_DATABASE }));
    expect(createGoogleConnectionRepository(database, otherBox).find(ADA)).toBeUndefined();
  });
});
