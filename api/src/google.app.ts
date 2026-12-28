import { createPlatform, type PlatformConfig } from '@ismou-workspace/app-server';
import { APP_PROTOCOL_PATHS, type AppSessionState, appEndpoint } from '@ismou-workspace/contracts';
import { createApiApp, type Logger, type SecretBox } from '@ismou-workspace/server-kit';
import { appIconSvg } from '@ismou-workspace/ui/brand';
import type { GoogleDatabase } from './database/google-database';
import type { GoogleConfig } from './google.config';
import { googleManifest } from './google.manifest';
import { GOOGLE_PATHS } from './google.paths';
import { createGoogleCalendarGateway } from './modules/calendars/google-calendar.gateway';
import { createGoogleCalendarProviders } from './modules/calendars/google-calendar.providers';
import { createGoogleClientRepository } from './modules/client/google-client.repository';
import { createGoogleClientService } from './modules/client/google-client.service';
import { createGoogleApiGateway } from './modules/connections/google-api.gateway';
import { createGoogleConnectionChanges } from './modules/connections/google-connection.changes';
import { createGoogleConnectionRepository } from './modules/connections/google-connection.repository';
import { createGoogleConnectionRoutes } from './modules/connections/google-connection.routes';
import { createGoogleConnectionService } from './modules/connections/google-connection.service';
import { createGoogleHomeRoutes } from './modules/connections/google-home.routes';
import { providersOfService } from './modules/connections/google-service.providers';
import { createGoogleContactProviders } from './modules/contacts/google-contact.providers';
import { createGoogleDriveGateway } from './modules/drive/google-drive.gateway';
import { createGoogleDriveProviders } from './modules/drive/google-drive.providers';
import { createGoogleEventGateway } from './modules/events/google-event.gateway';
import { createGoogleEventProviders } from './modules/events/google-event.providers';
import { createGoogleEventService } from './modules/events/google-event.service';
import { createServiceIconRoutes } from './modules/icons/service-icon.routes';
import { createInvitationHandlers } from './modules/invitations/handlers';
import { createGoogleAccountSettings } from './modules/settings/google-account.settings';
import { createGoogleAdministrationSettings } from './modules/settings/google-administration.settings';
import { createGoogleCounts } from './modules/settings/google-counts.service';

export interface GoogleAppOptions {
  database: GoogleDatabase;
  config: GoogleConfig;
  /** Seals the OAuth client's secret and the links' tokens in the database (`loadSecretKey`). */
  secrets: SecretBox;
  /** Logs every request and platform failures. Without one (tests), nothing is logged. */
  logger?: Logger;
  /** Outbound HTTP to the core (tests). Defaults to the global `fetch`. */
  fetch?: typeof globalThis.fetch;
  /** Outbound HTTP to Google (tests). Defaults to the global `fetch`. */
  googleFetch?: typeof globalThis.fetch;
}

/** What `@ismou-workspace/app-server` needs to know about the Google Bridge. */
export function googlePlatformConfig(
  config: GoogleConfig,
  fetch?: typeof globalThis.fetch,
): PlatformConfig {
  return {
    appUrl: config.publicUrl,
    coreUrl: config.coreUrl,
    coreInternalUrl: config.coreInternalUrl,
    manifest: googleManifest,
    icon: appIconSvg('google'),
    fetch,
  };
}

/**
 * Composition root of the Google Bridge: an app that keeps no data of its own, and provides
 * each account's Google contacts, calendars, events and Drive files to the platform's other apps.
 */
export function createGoogleApp({
  database,
  config,
  secrets,
  logger,
  fetch,
  googleFetch,
}: GoogleAppOptions) {
  const connections = createGoogleConnectionRepository(database, secrets);
  const clients = createGoogleClientRepository(database, secrets);
  // The providers take the links, while the links report their changes through the platform:
  // they reach it once requests come in.
  const linkChanges = createGoogleConnectionChanges({
    changes: {
      entity: (input) => platform.changes.entity(input),
    },
  });
  // The client at Google: set by an administrator in the bridge, none at first.
  const clientService = createGoogleClientService({
    clients,
    connections,
    changes: linkChanges,
    redirectUri: appEndpoint(config.publicUrl, GOOGLE_PATHS.callback),
    fetch: googleFetch,
  });
  const connectionService = createGoogleConnectionService({
    connections,
    oauth: clientService.oauth,
    changes: linkChanges,
  });
  const google = createGoogleApiGateway({ connectionService, fetch: googleFetch });
  const calendars = createGoogleCalendarGateway({ google });
  const drive = createGoogleDriveGateway({ google });
  const events = createGoogleEventGateway({ google });
  const eventService = createGoogleEventService({ events, calendars });
  const counts = createGoogleCounts({ google });
  const platform = createPlatform({
    database,
    config: googlePlatformConfig(config, fetch),
    logger,
    onAccountDeleted: (accountId) => connectionService.disconnect(accountId),
    handlers: createInvitationHandlers({
      withToken: (token, path) => platform.core.withToken(token, path),
      calendars,
      events,
      service: eventService,
      connections: connectionService,
    }),
    settings: {
      account: createGoogleAccountSettings({
        connectionService,
        google,
        counts,
      }),
      administration: createGoogleAdministrationSettings({
        clientService,
        connections,
      }),
    },
    providers: {
      ...providersOfService(
        'contacts',
        createGoogleContactProviders({ google }),
        connectionService,
      ),
      ...providersOfService(
        'calendar',
        {
          ...createGoogleCalendarProviders({ google, calendars }),
          ...createGoogleEventProviders({ google, calendars }),
        },
        connectionService,
      ),
      ...providersOfService(
        'drive',
        createGoogleDriveProviders({
          google,
          drive,
          changes: { entity: (input) => platform.changes.entity(input) },
        }),
        connectionService,
      ),
    },
  });

  // What the platform tells a web client of this: the bridge has none, and asks itself.
  async function isEnrolled() {
    const response = await platform.routes.request(APP_PROTOCOL_PATHS.session);
    // The core out of reach: the settings page says more than an error here would.
    if (!response.ok) return true;
    return ((await response.json()) as AppSessionState).status !== 'unenrolled';
  }

  return createApiApp({
    publicUrl: config.publicUrl,
    routes: [
      platform.routes,
      createServiceIconRoutes(),
      createGoogleConnectionRoutes({
        appUrl: config.publicUrl,
        coreUrl: config.coreUrl,
        connectionService,
        requirePermissions: platform.requirePermissions,
        logger,
      }),
      createGoogleHomeRoutes({
        appUrl: config.publicUrl,
        coreUrl: config.coreUrl,
        isEnrolled,
      }),
    ],
    // Other apps show the services' logos as the provider's.
    crossOriginResources: ['/icons/'],
    logger,
  });
}
