import type { Translation } from '@ismou-workspace/translations';
import type { GoogleMessages } from './en';

export const fr: Translation<GoogleMessages> = {
  layout: {
    appName: 'Bridge',
    navigation: 'Bridge',
    connection: 'Compte Google',
    settings: 'Réglages',
    backHome: 'Retour au compte Google',
  },
  connection: {
    title: 'Compte Google',
    description:
      'Liez votre compte Google : vos contacts, vos agendas et vos fichiers Google apparaissent dans Contacts, Agenda et Drive, lus chez Google, jamais copiés.',
    loadFailed: 'Impossible de lire votre lien avec Google',
    notConfigured: {
      title: 'Pas encore configuré',
      description:
        'Ce pont n’a pas encore de client Google : un administrateur lui en donne un, dans ses réglages.',
    },
    notLinked: {
      title: 'Aucun compte Google lié',
      description:
        'Google vous demande d’autoriser Ismou à lire et modifier vos contacts, vos agendas et vos fichiers.',
      link: 'Lier un compte Google',
    },
    linked: {
      title: 'Compte Google lié',
      description: (email: string, since: string) => `${email}, depuis le ${since}.`,
      where:
        'Vos contacts Google apparaissent dans Contacts, vos agendas Google dans Agenda, votre Google Drive dans Drive. Les modifications que vous y faites sont enregistrées chez Google.',
      unlink: 'Délier',
      unlinkFailed: 'Impossible de délier',
      choice: {
        title: 'Ce que le pont apporte',
        description:
          'Désactivez ce que vous ne voulez pas dans les autres applications : cela n’y apparaît plus, et revient tel quel une fois réactivé.',
        failed: 'Impossible de changer ce que le pont apporte',
        where: {
          contacts: 'Vos contacts Google, dans Contacts.',
          calendar: 'Vos agendas Google et leurs événements, dans Agenda.',
          drive: 'Votre Google Drive, dans Drive.',
        },
      },
      missing: {
        title: 'Liez à nouveau votre compte Google',
        description: (services: string) =>
          `Votre lien avec Google ne couvre pas tout ce que le pont apporte : ${services} n’affiche pas ce que vous avez chez Google tant que vous ne liez pas à nouveau votre compte, et que Google vous demande de l’autoriser.`,
        link: 'Lier à nouveau',
      },
      services: {
        contacts: 'Contacts',
        calendar: 'Agenda',
        drive: 'Drive',
      },
    },
  },
  settings: {
    title: 'Réglages',
    description: 'Comment ce pont joint Google, pour tout le monde sur la plateforme.',
    loadFailed: 'Impossible de lire les réglages',
    restricted: {
      title: 'Réservé aux administrateurs',
      description:
        'Seul un administrateur des applications de la plateforme peut changer ces réglages.',
    },
    client: {
      title: 'Client chez Google',
      description:
        'Le client OAuth de ce pont, créé dans la console Google Cloud comme « Application Web ». Sans lui, personne ne peut lier de compte Google.',
      configured: 'Défini',
      notConfigured: 'Non défini',
      redirectUri: 'URI de redirection',
      redirectUriHint:
        'Enregistrez-la parmi les URI de redirection autorisées du client chez Google.',
      clientId: 'ID client',
      clientIdHint:
        'Le changer met fin à tous les liens avec Google : chacun lie de nouveau son compte.',
      clientSecret: 'Code secret du client',
      clientSecretHint: 'Gardé sur le serveur : il n’est plus jamais affiché.',
      clientSecretKept:
        'Le secret enregistré se termine comme indiqué. Laissez le champ vide pour le garder.',
      save: 'Enregistrer',
      saved: 'Le client chez Google est enregistré',
      saveFailed: 'Impossible d’enregistrer le client',
    },
    removal: {
      sectionTitle: 'Retirer le client',
      sectionDescription:
        'Tous les liens avec Google prennent fin, et personne ne peut en créer tant qu’aucun client n’est défini.',
      open: 'Retirer le client',
      title: 'Retirer le client chez Google ?',
      description:
        'Le lien de chaque compte avec Google prend fin : leurs contacts, agendas et fichiers Google n’apparaissent plus.',
      failed: 'Impossible de retirer le client',
      confirm: 'Retirer',
    },
  },
};
