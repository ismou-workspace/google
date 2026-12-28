import type { SettingsDefinition } from '@ismou-workspace/app-server';
import {
  APP_PROTOCOL_PATHS,
  type Locale,
  RETURN_TO_PARAM,
  type SettingsAction,
  type SettingsBlock,
  type SettingsOverview,
  type SettingsPage,
} from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import { GOOGLE_PATHS } from '../../google.paths';
import type { GoogleApiGateway } from '../connections/google-api.gateway';
import type {
  GoogleConnection,
  GoogleConnectionService,
} from '../connections/google-connection.service';
import {
  GOOGLE_SERVICE_PRESENTATIONS,
  GOOGLE_SERVICES,
  type GoogleService,
} from '../connections/google-services';
import type { GoogleCounts, GoogleCountsService } from './google-counts.service';
import { GOOGLE_SETTINGS_MESSAGES, type GoogleSettingsWords } from './google-settings.messages';

export interface GoogleAccountSettingsOptions {
  connectionService: Pick<GoogleConnectionService, 'status' | 'setServiceEnabled' | 'disconnect'>;
  google: Pick<GoogleApiGateway, 'isNotResponding'>;
  counts: GoogleCountsService;
}

/** Signing in here first (silent) brings the browser back to the link's start. */
const CONNECT = `${APP_PROTOCOL_PATHS.signIn}?${new URLSearchParams({ [RETURN_TO_PARAM]: GOOGLE_PATHS.connect })}`;

/** The services of a link that show: on, and granted by Google. */
const broughtBy = ({ services, missingServices }: GoogleConnection) =>
  GOOGLE_SERVICES.filter((service) => services[service] && !missingServices.includes(service));

export function createGoogleAccountSettings({
  connectionService,
  google,
  counts,
}: GoogleAccountSettingsOptions): SettingsDefinition {
  /** A table that can't be read says so, as a failure rather than as "not connected". */
  function status(accountId: string, locale: Locale): GoogleConnection {
    try {
      return connectionService.status(accountId);
    } catch (error) {
      throw new HTTPException(502, {
        message: GOOGLE_SETTINGS_MESSAGES[locale].unreadable,
        cause: error,
      });
    }
  }

  const connectAction = (label: string): SettingsAction => ({ id: 'connect', label });

  function noClient(administrator: boolean, words: GoogleSettingsWords): SettingsBlock[] {
    return [
      {
        block: 'notice',
        tone: 'neutral',
        title: words.noClientTitle,
        text: words.noClientText,
        ...(administrator && { action: { id: 'set-up', label: words.setUp } }),
      },
    ];
  }

  function notLinked(words: GoogleSettingsWords): SettingsBlock[] {
    return [
      {
        block: 'section',
        title: words.preview,
        note: words.connectNote,
        fields: words.previews.map((label, index) => ({
          kind: 'info' as const,
          id: `preview-${index}`,
          label,
          value: '',
        })),
        actions: [connectAction(words.connect)],
      },
    ];
  }

  function linked(
    connection: GoogleConnection & { googleEmail: string; connectedAt: Date },
    notResponding: boolean,
    held: GoogleCounts,
    words: GoogleSettingsWords,
  ): SettingsBlock[] {
    const { services, missingServices } = connection;
    const hint = (service: GoogleService) => {
      const value = held[service];
      return value === undefined ? undefined : words.counts[service](value);
    };
    return [
      ...(notResponding
        ? [
            {
              block: 'notice' as const,
              tone: 'danger' as const,
              title: words.downTitle,
              text: words.downText,
              action: { id: 'retry', label: words.retry },
            },
          ]
        : []),
      ...(missingServices.length > 0
        ? [
            {
              block: 'notice' as const,
              tone: 'warning' as const,
              title: words.missingTitle,
              text: words.missingText(
                missingServices.map((service) => words.missingNames[service]),
              ),
              action: connectAction(words.allow),
            },
          ]
        : []),
      {
        block: 'list',
        id: 'services',
        title: words.show,
        note: words.showNote,
        items: GOOGLE_SERVICES.map((service) => {
          const description = hint(service);
          return {
            id: service,
            title: words.services[service],
            media: { image: GOOGLE_SERVICE_PRESENTATIONS[service].icon },
            ...(description !== undefined && { description }),
            field: {
              kind: 'toggle' as const,
              id: service,
              label: words.services[service],
              value: services[service] && !missingServices.includes(service),
              ...(missingServices.includes(service) && { disabled: words.notAllowed }),
            },
          };
        }),
      },
      {
        block: 'section',
        title: words.account,
        note: words.savedAtGoogle,
        fields: [
          {
            kind: 'info',
            id: 'account',
            label: connection.googleEmail,
            value: words.since(connection.connectedAt),
          },
        ],
        actions: [
          {
            id: 'disconnect',
            label: words.disconnect,
            tone: 'danger',
            confirm: {
              title: words.disconnectTitle,
              text: words.disconnectText,
              label: words.disconnectLabel,
            },
          },
        ],
      },
    ];
  }

  async function main(
    accountId: string,
    locale: Locale,
    of: string | undefined,
    administrator: boolean,
  ): Promise<SettingsPage> {
    const words = GOOGLE_SETTINGS_MESSAGES[locale];
    const connection = status(accountId, locale);
    const { configured, googleEmail, connectedAt } = connection;
    // Asking for the counts also tells whether Google answers now.
    const held = googleEmail ? await counts.of(accountId, broughtBy(connection)) : {};
    const failure = Object.hasOwn(words.failures, of ?? '')
      ? words.failures[of as keyof typeof words.failures]
      : undefined;
    const notResponding = google.isNotResponding(accountId);
    const body = !configured
      ? noClient(administrator, words)
      : googleEmail && connectedAt
        ? linked({ ...connection, googleEmail, connectedAt }, notResponding, held, words)
        : notLinked(words);
    return {
      title: words.title,
      ...(notResponding && configured && { refreshAfter: 30 }),
      blocks: [
        ...(failure
          ? [
              {
                block: 'notice' as const,
                tone: of === 'link-failed' ? ('danger' as const) : ('warning' as const),
                title: failure[0] as string,
                text: failure[1] as string,
              },
            ]
          : []),
        ...body,
      ],
    };
  }

  function overview(accountId: string, locale: Locale): SettingsOverview {
    const words = GOOGLE_SETTINGS_MESSAGES[locale];
    const { configured, googleEmail, missingServices } = status(accountId, locale);
    const linkedAccount = configured && googleEmail !== null;
    const attention: SettingsOverview['attention'] = !configured
      ? { tone: 'neutral', label: words.notSetUp }
      : !linkedAccount
        ? undefined
        : google.isNotResponding(accountId)
          ? { tone: 'danger', label: words.notResponding }
          : missingServices.length > 0
            ? { tone: 'warning', label: words.permissionNeeded }
            : undefined;
    return {
      summary: linkedAccount ? `${googleEmail} · ${words.connected}` : words.notConnected,
      ...(attention && { attention }),
      entries: [
        // A row of Sources once connected (or nobody can be), else one of "Connect an account".
        {
          label: words.title,
          page: 'main',
          keywords: [linkedAccount || !configured ? 'source' : 'source-add'],
        },
        ...(linkedAccount
          ? [
              ...GOOGLE_SERVICES.map((service) => ({
                label: words.services[service],
                page: 'main',
                field: service,
              })),
              { label: words.disconnectEntry, page: 'main' },
            ]
          : []),
      ],
    };
  }

  return {
    overview: ({ accountId, locale }) => overview(accountId, locale),

    pages: {
      main: {
        page: ({ accountId, locale, of, administrator = false }) =>
          main(accountId, locale, of, administrator),
        fields: Object.fromEntries(
          GOOGLE_SERVICES.map((service) => [
            `services/${service}`,
            ({ accountId, value }) => {
              connectionService.setServiceEnabled(accountId, service, value === true);
              counts.forget(accountId);
            },
          ]),
        ),
      },
    },

    actions: {
      connect: () => ({ open: CONNECT }),
      'set-up': () => ({ open: GOOGLE_PATHS.setUp }),
      async retry({ accountId }) {
        counts.forget(accountId);
        return {};
      },
      async disconnect({ accountId, locale }) {
        await connectionService.disconnect(accountId);
        counts.forget(accountId);
        return { message: GOOGLE_SETTINGS_MESSAGES[locale].disconnected };
      },
    },
  };
}
