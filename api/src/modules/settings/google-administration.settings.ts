import type { SettingsDefinition } from '@ismou-workspace/app-server';
import type { Locale, SettingsAction, SettingsPage } from '@ismou-workspace/contracts';
import { FieldError } from '@ismou-workspace/server-kit';
import { GoogleClientInputSchema, type GoogleClientService } from '../client/google-client.service';
import type { GoogleConnectionRepository } from '../connections/google-connection.repository';
import { GOOGLE_SETTINGS_MESSAGES } from './google-settings.messages';

export interface GoogleAdministrationSettingsOptions {
  clientService: GoogleClientService;
  connections: Pick<GoogleConnectionRepository, 'count'>;
}

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** The bridge's client at Google (scope `administration`). */
export function createGoogleAdministrationSettings({
  clientService,
  connections,
}: GoogleAdministrationSettingsOptions): SettingsDefinition {
  function setClient(locale: Locale): SettingsAction {
    const words = GOOGLE_SETTINGS_MESSAGES[locale];
    const { configured, clientId, clientSecretHint } = clientService.settings();
    return {
      id: 'set-client',
      label: configured ? words.changeClient : words.addClient,
      form: {
        blocks: [
          {
            block: 'section',
            fields: [
              {
                kind: 'text',
                id: 'client-id',
                label: words.clientId,
                value: clientId ?? '',
                format: 'code',
                required: true,
              },
              {
                kind: 'secret',
                id: 'client-secret',
                label: words.clientSecret,
                set: configured,
                ...(clientSecretHint && { lastCharacters: clientSecretHint }),
                required: !configured,
                minLength: 8,
              },
              ...(connections.count() > 0
                ? [
                    {
                      kind: 'toggle' as const,
                      id: 'end-links',
                      label: words.endLinks,
                      hint: words.endLinksHint,
                      value: false,
                    },
                  ]
                : []),
            ],
          },
        ],
        submit: words.save,
      },
    };
  }

  function main(locale: Locale): SettingsPage {
    const words = GOOGLE_SETTINGS_MESSAGES[locale];
    const { configured, clientId, clientSecretHint, redirectUri } = clientService.settings();
    return {
      title: words.everyone,
      blocks: [
        ...(configured
          ? []
          : [
              {
                block: 'notice' as const,
                tone: 'warning' as const,
                title: words.nobodyTitle,
                text: words.nobodyText,
              },
            ]),
        {
          block: 'section',
          title: words.add,
          fields: [
            {
              kind: 'info',
              id: 'redirect-uri',
              label: words.redirectUri,
              value: redirectUri,
              copyable: true,
            },
          ],
        },
        {
          block: 'section',
          title: words.copy,
          fields: [
            { kind: 'info', id: 'client-id-kept', label: words.clientId, value: clientId ?? '' },
            {
              kind: 'info',
              id: 'client-secret-kept',
              label: words.clientSecret,
              value: clientSecretHint ? words.ends(clientSecretHint) : '',
              status: clientSecretHint
                ? { tone: 'success', label: words.inPlace }
                : { tone: 'warning', label: words.missing },
            },
          ],
          actions: [
            setClient(locale),
            ...(configured
              ? [
                  {
                    id: 'remove-client',
                    label: words.removeClient,
                    tone: 'danger' as const,
                    confirm: {
                      title: words.removeClientTitle,
                      text: words.removeClientText,
                      label: words.removeClientLabel,
                    },
                  },
                ]
              : []),
          ],
        },
      ],
    };
  }

  return {
    overview({ locale }) {
      const words = GOOGLE_SETTINGS_MESSAGES[locale];
      const { configured, clientId } = clientService.settings();
      return {
        summary: (clientId ?? words.notSetUp).slice(0, 200),
        ...(!configured && { attention: { tone: 'neutral' as const, label: words.notSetUp } }),
        entries: [{ label: words.everyone, page: 'main' }],
      };
    },

    pages: {
      main: {
        page({ locale }) {
          return main(locale);
        },
      },
    },

    actions: {
      'set-client'({ accountId, locale, input }) {
        const words = GOOGLE_SETTINGS_MESSAGES[locale];
        const parsed = GoogleClientInputSchema.safeParse({
          clientId: textOf(input['client-id']),
          clientSecret: textOf(input['client-secret']) || undefined,
        });
        if (!parsed.success) {
          throw new FieldError({ 'client-id': words.badClientId });
        }
        const { clientId: known } = clientService.settings();
        const replaces = known !== null && known !== parsed.data.clientId;
        if (replaces && connections.count() > 0 && input['end-links'] !== true) {
          throw new FieldError({ 'end-links': words.endLinksNeeded });
        }
        clientService.update(parsed.data, accountId);
        return { message: words.saved };
      },

      'remove-client'({ locale }) {
        clientService.clear();
        return { message: GOOGLE_SETTINGS_MESSAGES[locale].removedClient };
      },
    },
  };
}
