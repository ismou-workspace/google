import type { LiveTopic } from '@ismou-workspace/contracts';
import { z } from 'zod';

/* Contract between the Google Bridge's web client and its API. */

/** Route patterns of the Google Bridge's API. */
export const GOOGLE_API_PATHS = {
  /** GET → `GoogleConnection`; DELETE → 204: forgets the account's Google account (`account:read`). */
  connection: '/api/google/connection',
  /**
   * PUT `GoogleServiceSetting` → `GoogleConnection`: turns one service of the account's link on or
   * off (`account:read`; a 409 without a link).
   */
  connectionService: '/api/google/connection/services/:service',
  /** GET: the logo of a service (`google-drive.svg`...), public: other apps show it as the provider's. */
  serviceIcon: '/icons/:file',
  /** GET: sends the browser to Google, to link the signed-in account's Google account. */
  connect: '/api/google/connect',
  /** GET: Google's redirect URI. */
  callback: '/api/google/callback',
  /**
   * GET → `GoogleClientSettings`; PUT `GoogleClientInput` → `GoogleClientSettings`; DELETE → 204:
   * the bridge's OAuth client at Google, for administrators of the platform's apps only.
   */
  client: '/api/google/client',
} as const;

/**
 * The topics of the bridge's own data (live updates): its server reports them when that data
 * changes, and they root the query keys of that data in its web client.
 */
export const GOOGLE_TOPICS = {
  /**
   * An account's link to Google (`GoogleConnection`), and what sets it up (the client at Google):
   * reported to the account whose link was made, changed or dropped.
   */
  connection: 'connection',
} as const satisfies Record<string, LiveTopic>;

/**
 * The bridge's OAuth client at Google, as administrators see it: the secret stays on the server,
 * only its last characters come back.
 */
export const GoogleClientSettingsSchema = z.object({
  configured: z.boolean(),
  clientId: z.string().nullable(),
  /** The last characters of the secret, to recognize it. */
  clientSecretHint: z.string().nullable(),
  /** What to register at Google as the client's redirect URI. */
  redirectUri: z.url(),
  updatedAt: z.iso.datetime().nullable(),
});

export type GoogleClientSettings = z.infer<typeof GoogleClientSettingsSchema>;

/** A Google Cloud OAuth client ID ("Web application"). */
const GoogleClientIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._-]+$/, 'Expected a Google OAuth client ID');

/** The client to use; without a secret, the one already saved is kept (only the ID changes). */
export const GoogleClientInputSchema = z.object({
  clientId: GoogleClientIdSchema,
  clientSecret: z.string().trim().min(1).max(200).optional(),
});

export type GoogleClientInput = z.infer<typeof GoogleClientInputSchema>;

/** What the bridge brings from Google, each by a scope of its own the account grants. */
export const GOOGLE_SERVICES = ['contacts', 'calendar', 'drive'] as const;
export const GoogleServiceSchema = z.enum(GOOGLE_SERVICES);
export type GoogleService = z.infer<typeof GoogleServiceSchema>;

/** Each service as other apps show it, where the bridge provides it: its own name and logo. */
export const GOOGLE_SERVICE_PRESENTATIONS: Readonly<
  Record<GoogleService, { name: string; icon: `/icons/${string}.svg` }>
> = {
  contacts: { name: 'Google Contacts', icon: '/icons/google-contacts.svg' },
  calendar: { name: 'Google Calendar', icon: '/icons/google-calendar.svg' },
  drive: { name: 'Google Drive', icon: '/icons/google-drive.svg' },
};

/** Turns a service of the link on or off. */
export const GoogleServiceSettingSchema = z.object({ enabled: z.boolean() });

export type GoogleServiceSetting = z.infer<typeof GoogleServiceSettingSchema>;

/** Whether the signed-in account linked its Google account to the bridge. */
export const GoogleConnectionSchema = z.object({
  /** The bridge has Google client credentials: without them, nothing can be linked. */
  configured: z.boolean(),
  /** The Google account linked, if any. */
  googleEmail: z.email().nullable(),
  connectedAt: z.iso.datetime().nullable(),
  /**
   * What the link doesn't let the bridge reach (the bridge asks for more since, or the account
   * left some out at Google): linking again asks for it. Empty without a link.
   */
  missingServices: z.array(GoogleServiceSchema),
  /**
   * Which services the account keeps on: those turned off show nowhere (their lists are empty,
   * other apps stop showing them as the account's). All on without a link.
   */
  services: z.record(GoogleServiceSchema, z.boolean()),
});

export type GoogleConnection = z.infer<typeof GoogleConnectionSchema>;
