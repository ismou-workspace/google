/** The routes of the Google Bridge. */
export const GOOGLE_PATHS = {
  /** GET: the page of this source in the core's Settings, or its enrollment there. */
  root: '/',
  /** GET: the page of the core's Settings where an administrator adds the client at Google. */
  setUp: '/api/google/set-up',
  /** GET: sends the browser to Google, to link the signed-in account's Google account. */
  connect: '/api/google/connect',
  /** GET: Google's redirect URI. */
  callback: '/api/google/callback',
  /** GET: the logo of a service (`google-drive.svg`...), public: other apps show it as the provider's. */
  serviceIcon: '/icons/:file',
} as const;
