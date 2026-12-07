import type { GoogleService } from '@ismou-workspace/google-contracts';

/** Google Drive's logo: its triangle of three colours. */
const DRIVE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 87.3 78"><path fill="#0066da" d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8H0c0 1.55.4 3.1 1.2 4.5z"/><path fill="#00ac47" d="M43.65 25 29.9 1.2c-1.35.8-2.5 1.9-3.3 3.3L1.2 48.5A9.06 9.06 0 0 0 0 53h27.5z"/><path fill="#ea4335" d="M73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5H59.798l5.852 11.5z"/><path fill="#00832d" d="M43.65 25 57.4 1.2C56.05.4 54.5 0 52.9 0H34.4c-1.6 0-3.15.45-4.5 1.2z"/><path fill="#2684fc" d="M59.8 53H27.5L13.75 76.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z"/><path fill="#ffba00" d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3L43.65 25 59.8 53h27.45c0-1.55-.4-3.1-1.2-4.5z"/></svg>`;

/** Google Calendar's logo: a page of its four colours, the day of the month on it. */
const CALENDAR = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><path fill="#fff" d="M152.6 47.4H47.4v105.2h105.2z"/><path fill="#ea4335" d="M152.6 200 200 152.6h-47.4z"/><path fill="#fbbc04" d="M200 47.4h-47.4v105.2H200z"/><path fill="#34a853" d="M152.6 152.6H47.4V200h105.2z"/><path fill="#188038" d="M0 152.6v31.6C0 192.9 7.1 200 15.8 200h31.6v-47.4z"/><path fill="#1967d2" d="M200 47.4V15.8C200 7.1 192.9 0 184.2 0h-31.6v47.4z"/><path fill="#4285f4" d="M152.6 0H15.8C7.1 0 0 7.1 0 15.8v136.8h47.4V47.4h105.2z"/><text x="100" y="128" fill="#4285f4" font-family="Arial,Helvetica,sans-serif" font-size="72" font-weight="700" text-anchor="middle">31</text></svg>`;

/** Google Contacts' logo: a person, in Google's blues. */
const CONTACTS = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><circle cx="96" cy="64" r="40" fill="#4285f4"/><path fill="#1967d2" d="M96 120c-35.3 0-72 17.6-72 40v16c0 4.4 3.6 8 8 8h128c4.4 0 8-3.6 8-8v-16c0-22.4-36.7-40-72-40z"/></svg>`;

/** Each service's logo, as other apps show it where the bridge provides that service. */
export const SERVICE_LOGOS: Readonly<Record<GoogleService, string>> = {
  drive: DRIVE,
  calendar: CALENDAR,
  contacts: CONTACTS,
};
