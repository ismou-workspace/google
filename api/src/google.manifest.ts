import { calendarType, eventType } from '@ismou-workspace/calendar-contracts';
import { contactType } from '@ismou-workspace/contacts-contracts';
import type { AppManifestDeclaration } from '@ismou-workspace/contracts';
import { driveItemType } from '@ismou-workspace/drive-contracts';
import { GOOGLE_SERVICE_PRESENTATIONS } from '@ismou-workspace/google-contracts';

const { contacts, calendar, drive } = GOOGLE_SERVICE_PRESENTATIONS;

export const googleManifest: AppManifestDeclaration = {
  id: 'google',
  name: 'Google Bridge',
  description:
    'Your Google contacts, calendars and Drive in Contacts, Calendar and Drive, read where they live, never copied.',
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
  ],
  types: [contactType, calendarType, eventType, driveItemType],
  // A bridge people seldom open themselves: under the app switcher's "Show more".
  listed: false,
  // Where it provides, each service shows as itself: "Google Drive" in Drive.
  providers: {
    'contacts.contact': contacts,
    'calendar.calendar': calendar,
    'calendar.event': calendar,
    'drive.item': drive,
  },
};
