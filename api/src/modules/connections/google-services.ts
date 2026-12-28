/** What the bridge brings from Google, each by a scope of its own the account grants. */
export const GOOGLE_SERVICES = ['contacts', 'calendar', 'drive'] as const;
export type GoogleService = (typeof GOOGLE_SERVICES)[number];

/** Each service as other apps show it, where the bridge provides it: its own name and logo. */
export const GOOGLE_SERVICE_PRESENTATIONS: Readonly<
  Record<GoogleService, { name: string; icon: `/icons/${string}.svg` }>
> = {
  contacts: { name: 'Google Contacts', icon: '/icons/google-contacts.svg' },
  calendar: { name: 'Google Calendar', icon: '/icons/google-calendar.svg' },
  drive: { name: 'Google Drive', icon: '/icons/google-drive.svg' },
};
