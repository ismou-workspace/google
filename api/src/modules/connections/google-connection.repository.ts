import type { GoogleService } from '@ismou-workspace/google-contracts';
import type { SecretBox } from '@ismou-workspace/server-kit';
import { eq, lte } from 'drizzle-orm';
import type { GoogleDatabase } from '../../database/google-database';
import { googleConnections } from './google-connection.entity';
import { googleLinkAttempts } from './google-link-attempt.entity';

/** A Google account linked to a platform account. */
export interface GoogleConnectionRecord {
  accountId: string;
  googleEmail: string;
  refreshToken: string;
  accessToken: string;
  accessTokenExpiresAt: Date;
  connectedAt: Date;
  /** What Google granted the link (space-separated scopes). */
  scope: string;
  /** The services the account turned off. */
  disabledServices: GoogleService[];
}

/** A link to Google under way. */
export interface GoogleLinkAttempt {
  state: string;
  codeVerifier: string;
  accountId: string;
  expiresAt: Date;
}

type Tokens = Pick<
  GoogleConnectionRecord,
  'accessToken' | 'accessTokenExpiresAt' | 'refreshToken'
> &
  Partial<Pick<GoogleConnectionRecord, 'scope'>>;

/**
 * The links to Google: their tokens sealed in the database, opened as they are read. A sealed
 * token differs at each sealing: which link a token belongs to is told by opening it.
 */
export function createGoogleConnectionRepository(database: GoogleDatabase, secrets: SecretBox) {
  const row = (accountId: string) =>
    database
      .select()
      .from(googleConnections)
      .where(eq(googleConnections.accountId, accountId))
      .get();

  /** The link, its tokens opened; none when the bridge's key can't open them. */
  function open(
    found: typeof googleConnections.$inferSelect | undefined,
  ): GoogleConnectionRecord | undefined {
    if (!found) return undefined;
    const refreshToken = secrets.open(found.refreshToken);
    const accessToken = secrets.open(found.accessToken);
    return refreshToken !== undefined && accessToken !== undefined
      ? { ...found, refreshToken, accessToken }
      : undefined;
  }

  const sealed = <Values extends Partial<Tokens>>(values: Values): Values => ({
    ...values,
    ...(values.refreshToken !== undefined && { refreshToken: secrets.seal(values.refreshToken) }),
    ...(values.accessToken !== undefined && { accessToken: secrets.seal(values.accessToken) }),
  });

  /** Whether the account's link is still the one made with `refreshToken`. */
  const isLinkOf = (accountId: string, refreshToken: string) =>
    open(row(accountId))?.refreshToken === refreshToken;

  return {
    find(accountId: string): GoogleConnectionRecord | undefined {
      return open(row(accountId));
    },

    /** Links (or links again) the account's Google account: the services it turned off stay off. */
    replace(connection: Omit<GoogleConnectionRecord, 'disabledServices'>) {
      const { accountId, ...values } = sealed(connection);
      database
        .insert(googleConnections)
        .values({ accountId, ...values })
        .onConflictDoUpdate({ target: googleConnections.accountId, set: values })
        .run();
    },

    /**
     * Keeps the access token refreshed (and the refresh token, when Google rotates it, and the
     * scope, when Google tells it): only while the link is still the one refreshed from
     * `refreshedFrom` (not linked again since).
     */
    updateTokens(accountId: string, refreshedFrom: string, tokens: Tokens) {
      database.transaction((transaction) => {
        if (!isLinkOf(accountId, refreshedFrom)) return;
        transaction
          .update(googleConnections)
          .set(sealed(tokens))
          .where(eq(googleConnections.accountId, accountId))
          .run();
      });
    },

    /**
     * Drops the link made with `refreshToken`, unless the account linked again since: whether it
     * did.
     */
    deleteByRefreshToken(accountId: string, refreshToken: string): boolean {
      return database.transaction((transaction) => {
        if (!isLinkOf(accountId, refreshToken)) return false;
        transaction
          .delete(googleConnections)
          .where(eq(googleConnections.accountId, accountId))
          .run();
        return true;
      });
    },

    /** Turns a service of the account's link on or off; `false` without a link. */
    setServiceEnabled(accountId: string, service: GoogleService, enabled: boolean): boolean {
      return database.transaction((transaction) => {
        const found = transaction
          .select({ disabledServices: googleConnections.disabledServices })
          .from(googleConnections)
          .where(eq(googleConnections.accountId, accountId))
          .get();
        if (!found) return false;
        const others = found.disabledServices.filter((disabled) => disabled !== service);
        transaction
          .update(googleConnections)
          .set({ disabledServices: enabled ? others : [...others, service] })
          .where(eq(googleConnections.accountId, accountId))
          .run();
        return true;
      });
    },

    delete(accountId: string) {
      database.delete(googleConnections).where(eq(googleConnections.accountId, accountId)).run();
    },

    /**
     * Every link and pending link: they belong to a client the bridge no longer uses. The
     * accounts whose link it dropped.
     */
    deleteAll(): string[] {
      const dropped = database
        .delete(googleConnections)
        .returning({ accountId: googleConnections.accountId })
        .all();
      database.delete(googleLinkAttempts).run();
      return dropped.map(({ accountId }) => accountId);
    },

    /** Seals the tokens earlier versions kept in the clear: once, at the start. */
    sealCleartext() {
      database.transaction((transaction) => {
        for (const found of transaction.select().from(googleConnections).all()) {
          const { refreshToken, accessToken } = found;
          if (secrets.isSealed(refreshToken) && secrets.isSealed(accessToken)) continue;
          transaction
            .update(googleConnections)
            .set({
              refreshToken: secrets.isSealed(refreshToken)
                ? refreshToken
                : secrets.seal(refreshToken),
              accessToken: secrets.isSealed(accessToken) ? accessToken : secrets.seal(accessToken),
            })
            .where(eq(googleConnections.accountId, found.accountId))
            .run();
        }
      });
    },

    createAttempt(attempt: GoogleLinkAttempt) {
      database
        .delete(googleLinkAttempts)
        .where(lte(googleLinkAttempts.expiresAt, new Date()))
        .run();
      database.insert(googleLinkAttempts).values(attempt).run();
    },

    /** Deletes and returns the attempt: an attempt is usable once. */
    consumeAttempt(state: string): GoogleLinkAttempt | undefined {
      return database
        .delete(googleLinkAttempts)
        .where(eq(googleLinkAttempts.state, state))
        .returning()
        .get();
    },
  };
}

export type GoogleConnectionRepository = ReturnType<typeof createGoogleConnectionRepository>;
