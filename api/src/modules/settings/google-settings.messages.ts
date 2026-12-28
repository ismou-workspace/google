import type { Locale } from '@ismou-workspace/contracts';
import type { GoogleService } from '../connections/google-services';

const listFormat = (locale: Locale, items: readonly string[]) =>
  new Intl.ListFormat(locale, { type: 'conjunction' }).format(items);

function sizeOf(locale: Locale, bytes: number): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;
  const step = bytes < 1 ? 0 : Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 4);
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: units[step],
    unitDisplay: 'short',
    maximumFractionDigits: step > 2 ? 1 : 0,
  }).format(bytes / 1024 ** step);
}

const dayOf = (locale: Locale, date: Date) =>
  new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }),
  }).format(date);

const counted = (locale: Locale, count: number, one: string, many: string) =>
  `${new Intl.NumberFormat(locale).format(count)} ${new Intl.PluralRules(locale).select(count) === 'one' ? one : many}`;

export const GOOGLE_SETTINGS_MESSAGES = {
  en: {
    title: 'Google',
    connected: 'Connected',
    notConnected: 'Not connected',
    notResponding: 'Not responding',
    permissionNeeded: 'Permission needed',
    notSetUp: 'Not set up',
    noClientTitle: 'Google isn’t set up on your server',
    noClientText: 'An administrator needs to add a client ID first.',
    setUp: 'Set up Google',
    preview: 'What you’ll see',
    previews: ['Your contacts', 'Your calendars and their events', 'Your files'],
    connect: 'Connect Google',
    connectNote: 'One account per person. You have 10 minutes to finish at Google.',
    downTitle: 'Google isn’t responding',
    downText: 'Its contacts, calendars and files are hidden until it’s back. Nothing is lost.',
    retry: 'Try again',
    missingTitle: 'Permission needed',
    missingText: (services: readonly string[]) =>
      `Ismou can no longer read these from Google: ${listFormat('en', services)}.`,
    allow: 'Allow access',
    notAllowed: 'Google doesn’t allow it yet.',
    show: 'What to show',
    showNote:
      'Turning a service off hides it from your apps. Turn it back on and everything returns.',
    services: { contacts: 'Contacts', calendar: 'Calendars', drive: 'Files' } as Record<
      GoogleService,
      string
    >,
    missingNames: { contacts: 'contacts', calendar: 'calendars', drive: 'files' } as Record<
      GoogleService,
      string
    >,
    counts: {
      contacts: (count: number) => counted('en', count, 'contact', 'contacts'),
      calendar: (count: number) => counted('en', count, 'calendar', 'calendars'),
      drive: (bytes: number) => sizeOf('en', bytes),
    } satisfies Record<GoogleService, (value: number) => string>,
    account: 'Account',
    savedAtGoogle: 'Changes you make here are saved at Google.',
    since: (date: Date) => `Connected since ${dayOf('en', date)}`,
    disconnect: 'Remove Google from Ismou',
    disconnectEntry: 'Disconnect',
    disconnectTitle: 'Remove Google?',
    disconnectText:
      'Nothing is deleted from Google. Its contacts, calendars and files will no longer appear here, and Ismou will lose access.',
    disconnectLabel: 'Remove',
    disconnected: 'Google removed. Nothing was deleted from it.',
    failures: {
      'link-expired': [
        'That took too long',
        'Google’s page stays valid for 10 minutes. Connect again.',
      ],
      'link-refused': ['Google wasn’t connected', 'You didn’t allow access. Nothing has changed.'],
      'link-failed': ['Google couldn’t be connected', 'Try again in a moment.'],
    },
    unreadable: 'Couldn’t load your Google connection.',
    everyone: 'Google for everyone',
    nobodyTitle: 'Nobody can connect Google yet',
    nobodyText:
      'Create a “Web application” client in the Google Cloud console, then paste its details here.',
    add: 'Add this in Google',
    redirectUri: 'Redirect URI',
    copy: 'Copy these from Google',
    clientId: 'Client ID',
    clientSecret: 'Client secret',
    ends: (end: string) => `Ends in ${end}`,
    inPlace: 'In place',
    missing: 'Missing',
    addClient: 'Add the client',
    changeClient: 'Change',
    save: 'Save',
    badClientId: 'Use only letters, numbers, dots and hyphens.',
    endLinks: 'Disconnect everyone',
    endLinksHint: 'Needed when the client ID changes.',
    endLinksNeeded: 'Change the client? Everyone will need to connect Google again.',
    saved: 'Client saved',
    removeClient: 'Remove Google for everyone',
    removeClientTitle: 'Remove Google for everyone?',
    removeClientText:
      'Every connected account will be disconnected. Nothing is deleted from Google.',
    removeClientLabel: 'Remove',
    removedClient: 'Google removed for everyone',
  },
  fr: {
    title: 'Google',
    connected: 'Relié',
    notConnected: 'Non relié',
    notResponding: 'Ne répond pas',
    permissionNeeded: 'Autorisation nécessaire',
    notSetUp: 'Pas configuré',
    noClientTitle: 'Google n’est pas configuré sur votre serveur',
    noClientText: 'Un administrateur doit d’abord ajouter un ID client.',
    setUp: 'Configurer Google',
    preview: 'Ce que vous verrez',
    previews: ['Vos contacts', 'Vos agendas et leurs événements', 'Vos fichiers'],
    connect: 'Relier Google',
    connectNote: 'Un compte par personne. Vous avez 10 minutes pour terminer chez Google.',
    downTitle: 'Google ne répond pas',
    downText:
      'Ses contacts, agendas et fichiers sont masqués jusqu’à son retour. Rien n’est perdu.',
    retry: 'Réessayer',
    missingTitle: 'Autorisation nécessaire',
    missingText: (services: readonly string[]) =>
      `Ismou ne peut plus lire ceci chez Google : ${listFormat('fr', services)}.`,
    allow: 'Autoriser l’accès',
    notAllowed: 'Google ne l’autorise pas encore.',
    show: 'Ce qui s’affiche',
    showNote: 'Un service désactivé disparaît de vos applications. Réactivez-le et tout revient.',
    services: { contacts: 'Contacts', calendar: 'Agendas', drive: 'Fichiers' } as Record<
      GoogleService,
      string
    >,
    missingNames: { contacts: 'contacts', calendar: 'agendas', drive: 'fichiers' } as Record<
      GoogleService,
      string
    >,
    counts: {
      contacts: (count: number) => counted('fr', count, 'contact', 'contacts'),
      calendar: (count: number) => counted('fr', count, 'agenda', 'agendas'),
      drive: (bytes: number) => sizeOf('fr', bytes),
    } satisfies Record<GoogleService, (value: number) => string>,
    account: 'Compte',
    savedAtGoogle: 'Vos modifications sont enregistrées chez Google.',
    since: (date: Date) => `Relié depuis le ${dayOf('fr', date)}`,
    disconnect: 'Retirer Google d’Ismou',
    disconnectEntry: 'Déconnecter',
    disconnectTitle: 'Retirer Google ?',
    disconnectText:
      'Rien n’est supprimé chez Google. Ses contacts, agendas et fichiers n’apparaîtront plus ici, et Ismou n’y aura plus accès.',
    disconnectLabel: 'Retirer',
    disconnected: 'Google retiré. Rien n’y a été supprimé.',
    failures: {
      'link-expired': [
        'C’était trop long',
        'La page de Google reste valable 10 minutes. Reliez de nouveau.',
      ],
      'link-refused': [
        'Google n’est pas relié',
        'Vous n’avez pas autorisé l’accès. Rien n’a changé.',
      ],
      'link-failed': ['Impossible de relier Google', 'Réessayez dans un instant.'],
    },
    unreadable: 'Impossible de charger votre connexion Google.',
    everyone: 'Google pour tout le monde',
    nobodyTitle: 'Personne ne peut encore relier Google',
    nobodyText:
      'Créez un client « Application Web » dans la console Google Cloud, puis collez ses informations ici.',
    add: 'À ajouter chez Google',
    redirectUri: 'URI de redirection',
    copy: 'À copier depuis Google',
    clientId: 'ID client',
    clientSecret: 'Code secret du client',
    ends: (end: string) => `Se termine par ${end}`,
    inPlace: 'En place',
    missing: 'Manquant',
    addClient: 'Ajouter le client',
    changeClient: 'Modifier',
    save: 'Enregistrer',
    badClientId: 'Seulement des lettres, des chiffres, des points et des tirets.',
    endLinks: 'Déconnecter tout le monde',
    endLinksHint: 'Nécessaire si l’ID client change.',
    endLinksNeeded: 'Changer de client ? Chacun devra relier Google de nouveau.',
    saved: 'Client enregistré',
    removeClient: 'Retirer Google pour tout le monde',
    removeClientTitle: 'Retirer Google pour tout le monde ?',
    removeClientText:
      'Tous les comptes reliés seront déconnectés. Rien n’est supprimé chez Google.',
    removeClientLabel: 'Retirer',
    removedClient: 'Google retiré pour tout le monde',
  },
} satisfies Record<Locale, unknown>;

export type GoogleSettingsWords = (typeof GOOGLE_SETTINGS_MESSAGES)['en'];
