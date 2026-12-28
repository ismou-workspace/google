import { GOOGLE_SERVICES, type GoogleService } from './google-services';

/** The scope each service needs at Google: read and written. */
const SERVICE_SCOPES: Readonly<Record<GoogleService, string>> = {
  contacts: 'https://www.googleapis.com/auth/contacts',
  calendar: 'https://www.googleapis.com/auth/calendar',
  drive: 'https://www.googleapis.com/auth/drive',
};

/**
 * What the bridge asks Google for: who the Google account is, its contacts, its calendars
 * (created, renamed and deleted too) with their events, and its Drive, read and written.
 */
export const GOOGLE_SCOPE = ['openid', 'email', ...Object.values(SERVICE_SCOPES)].join(' ');

/** The services a granted scope (Google's, space-separated) leaves out. */
export function missingServices(grantedScope: string): GoogleService[] {
  const granted = new Set(grantedScope.split(' '));
  return GOOGLE_SERVICES.filter((service) => !granted.has(SERVICE_SCOPES[service]));
}
