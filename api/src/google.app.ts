import { createPlatform, type PlatformConfig } from '@ismou-workspace/app-server';
import { appEndpoint } from '@ismou-workspace/contracts';
import { GOOGLE_API_PATHS } from '@ismou-workspace/google-contracts';
import { createApiApp, type Logger, type SecretBox } from '@ismou-workspace/server-kit';
import { appFaviconSvg } from '@ismou-workspace/ui/brand';
import type { GoogleDatabase } from './database/google-database';
import type { GoogleConfig } from './google.config';
import { googleManifest } from './google.manifest';
import { createGoogleCalendarGateway } from './modules/calendars/google-calendar.gateway';
import { createGoogleCalendarProviders } from './modules/calendars/google-calendar.providers';
import { createGoogleClientRepository } from './modules/client/google-client.repository';
import { createGoogleClientRoutes } from './modules/client/google-client.routes';
import { createGoogleClientService } from './modules/client/google-client.service';
import { createGoogleApiGateway } from './modules/connections/google-api.gateway';
import { createGoogleConnectionChanges } from './modules/connections/google-connection.changes';
import { createGoogleConnectionRepository } from './modules/connections/google-connection.repository';
import { createGoogleConnectionRoutes } from './modules/connections/google-connection.routes';
import { createGoogleConnectionService } from './modules/connections/google-connection.service';
import { providersOfService } from './modules/connections/google-service.providers';
import { createGoogleContactProviders } from './modules/contacts/google-contact.providers';
import { createGoogleDriveGateway } from './modules/drive/google-drive.gateway';
import { createGoogleDriveProviders } from './modules/drive/google-drive.providers';
import { createGoogleEventProviders } from './modules/events/google-event.providers';
import { createServiceIconRoutes } from './modules/icons/service-icon.routes';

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
    icon: appFaviconSvg('google'),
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
  clients.sealCleartext();
  connections.sealCleartext();
  // The providers take the links, while the links report their changes through the platform:
  // they reach it once requests come in.
  const linkChanges = createGoogleConnectionChanges({
    changes: {
      entity: (input) => platform.changes.entity(input),
      topic: (accountId, topic) => platform.changes.topic(accountId, topic),
    },
  });
  // The client at Google: set by an administrator in the bridge, none at first.
  const clientService = createGoogleClientService({
    clients,
    connections,
    changes: linkChanges,
    redirectUri: appEndpoint(config.publicUrl, GOOGLE_API_PATHS.callback),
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
  const platform = createPlatform({
    database,
    config: googlePlatformConfig(config, fetch),
    logger,
    onAccountDeleted: (accountId) => connectionService.disconnect(accountId),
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
        createGoogleDriveProviders({ google, drive }),
        connectionService,
      ),
    },
  });

  return createApiApp({
    publicUrl: config.publicUrl,
    routes: [
      platform.routes,
      createServiceIconRoutes(),
      createGoogleConnectionRoutes({
        appUrl: config.publicUrl,
        connectionService,
        requirePermissions: platform.requirePermissions,
      }),
      createGoogleClientRoutes({
        clientService,
        requireAdministrator: platform.requireAdministrator,
      }),
    ],
    // Other apps show the services' logos as the provider's.
    crossOriginResources: ['/icons/'],
    webClient: config.webRoot
      ? { root: config.webRoot, serverPrefixes: ['/api/', '/.well-known/', '/icons/'] }
      : undefined,
    logger,
  });
}
