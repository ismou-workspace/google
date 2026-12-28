import { calendarType, eventType } from '@ismou-workspace/calendar-contracts';
import { contactType } from '@ismou-workspace/contacts-contracts';
import { APP_PROTOCOL_PATHS, type AppManifestDeclaration } from '@ismou-workspace/contracts';
import { driveItemType } from '@ismou-workspace/drive-contracts';
import {
  MAIL_INVITATION_ACTIONS,
  MAIL_INVITATION_KINDS,
  MAIL_INVITATION_TYPE_ID,
  mailInvitationType,
} from '@ismou-workspace/mail-contracts';
import { GOOGLE_SERVICE_PRESENTATIONS } from './modules/connections/google-services';

const { contacts, calendar, drive } = GOOGLE_SERVICE_PRESENTATIONS;
const { look, accept, tentative, decline } = MAIL_INVITATION_ACTIONS;

export const googleManifest: AppManifestDeclaration = {
  id: 'google',
  name: 'Google',
  description:
    'Your Google contacts, calendars and files, shown with the others and changed at Google.',
  // Signing in needs the account; the rest is what the bridge provides, read and changed at
  // Google. It never shares: no `share` permission.
  permissions: [
    'account:read',
    'contacts.contact:read',
    'contacts.contact:write',
    'calendar.calendar:read',
    'calendar.calendar:write',
    'calendar.event:read',
    'calendar.event:write',
    'drive.item:read',
    'drive.item:write',
    // An invitation received by email is answered at Google.
    'mail.invitation:read',
    'mail.invitation:respond',
  ],
  types: [contactType, calendarType, eventType, driveItemType, mailInvitationType],
  kinds: {
    [MAIL_INVITATION_TYPE_ID]: MAIL_INVITATION_KINDS.map((kind) => ({
      kind,
      icon: APP_PROTOCOL_PATHS.icon,
    })),
  },
  handles: {
    [MAIL_INVITATION_TYPE_ID]: Object.fromEntries(
      [look, accept, tentative, decline].map((action) => [action, [...MAIL_INVITATION_KINDS]]),
    ),
  },
  // A source, set up in Settings: it has no page to open.
  listed: false,
  settings: { scopes: ['account', 'administration'], place: 'sources' },
  // Where it provides, each service shows as itself: "Google Drive" in Drive.
  providers: {
    'contacts.contact': contacts,
    'calendar.calendar': calendar,
    'calendar.event': calendar,
    'drive.item': drive,
  },
};
