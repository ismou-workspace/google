import {
  GOOGLE_API_PATHS,
  GOOGLE_SERVICE_PRESENTATIONS,
  GOOGLE_SERVICES,
} from '@ismou-workspace/google-contracts';
import { useLocale } from '@ismou-workspace/translations/react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  AppLogo,
  Button,
  ErrorAlert,
  PageHeader,
  SettingsSection,
  Skeleton,
  Stack,
  SwitchField,
  Text,
  toast,
} from '@ismou-workspace/ui';
import { appPath } from '@ismou-workspace/web-kit';
import { WarningIcon } from '@phosphor-icons/react';
import { useConnection, useDisconnect, useSetServiceEnabled } from '../features/use-connection';
import { useMessages } from '../translations';

/**
 * The signed-in account's link to Google: once linked, its Google contacts, calendars and files
 * show in Contacts, Calendar and Drive, read where they live.
 */
export function ConnectionPage() {
  const messages = useMessages();
  const t = messages.connection;
  const locale = useLocale();
  const connection = useConnection();
  const disconnect = useDisconnect();
  const setServiceEnabled = useSetServiceEnabled({
    onError: (error) => toast.error(t.linked.choice.failed, { description: error.message }),
  });

  function renderBody() {
    if (connection.isError) return <ErrorAlert title={t.loadFailed} error={connection.error} />;
    if (!connection.data) return <Skeleton className="h-24 w-full rounded-lg" />;
    const { configured, googleEmail, connectedAt, missingServices, services } = connection.data;
    if (!configured) {
      return (
        <Alert variant="warning">
          <WarningIcon />
          <AlertTitle>{t.notConfigured.title}</AlertTitle>
          <AlertDescription>{t.notConfigured.description}</AlertDescription>
        </Alert>
      );
    }
    if (!googleEmail || !connectedAt) {
      return (
        <SettingsSection title={t.notLinked.title} description={t.notLinked.description}>
          <Button asChild className="self-start">
            <a href={appPath(GOOGLE_API_PATHS.connect)}>{t.notLinked.link}</a>
          </Button>
        </SettingsSection>
      );
    }
    const since = new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(
      new Date(connectedAt),
    );
    return (
      <>
        <SettingsSection
          title={t.linked.title}
          description={t.linked.description(googleEmail, since)}
        >
          <Text muted>{t.linked.where}</Text>
          {missingServices.length > 0 && (
            <>
              <Alert variant="warning">
                <WarningIcon />
                <AlertTitle>{t.linked.missing.title}</AlertTitle>
                <AlertDescription>
                  {t.linked.missing.description(
                    new Intl.ListFormat(locale, { type: 'conjunction' }).format(
                      missingServices.map((service) => t.linked.services[service]),
                    ),
                  )}
                </AlertDescription>
              </Alert>
              <Button asChild className="self-start">
                <a href={appPath(GOOGLE_API_PATHS.connect)}>{t.linked.missing.link}</a>
              </Button>
            </>
          )}
          <ErrorAlert title={t.linked.unlinkFailed} error={disconnect.error} />
          <Button
            variant="outline"
            className="self-start"
            loading={disconnect.isPending}
            onClick={() => disconnect.mutate()}
          >
            {t.linked.unlink}
          </Button>
        </SettingsSection>
        <SettingsSection title={t.linked.choice.title} description={t.linked.choice.description}>
          <Stack gap="md">
            {GOOGLE_SERVICES.map((service) => {
              const { name, icon } = GOOGLE_SERVICE_PRESENTATIONS[service];
              return (
                <SwitchField
                  key={service}
                  id={`google-service-${service}`}
                  media={<AppLogo src={appPath(icon)} name={name} size="md" />}
                  label={name}
                  description={t.linked.choice.where[service]}
                  checked={services[service]}
                  onCheckedChange={(enabled) => setServiceEnabled.mutate({ service, enabled })}
                />
              );
            })}
          </Stack>
        </SettingsSection>
      </>
    );
  }

  return (
    <Stack gap="xl" className="max-w-3xl">
      <PageHeader title={t.title} description={t.description} />
      {renderBody()}
    </Stack>
  );
}
