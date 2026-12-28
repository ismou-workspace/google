import {
  appEndpointWith,
  CORE_PROTOCOL_PATHS,
  coreSettingsUrl,
  ENROLL_PARAM,
} from '@ismou-workspace/contracts';
import { Hono } from 'hono';
import { GOOGLE_PATHS } from '../../google.paths';

export interface GoogleHomeRoutesOptions {
  appUrl: string;
  coreUrl: string;
  isEnrolled: () => Promise<boolean>;
}

/**
 * The bridge has no page of its own: opening it leads to its page in the core's Settings, or,
 * while the core doesn't know it, to the review that enrolls it.
 */
export function createGoogleHomeRoutes({ appUrl, coreUrl, isEnrolled }: GoogleHomeRoutesOptions) {
  const setUp = coreSettingsUrl(coreUrl, { place: 'admin', appId: 'google' });
  // A settings action can only send the browser to a path of the app (a link of its own takes
  // `https` alone, and a server reached at its address has none).
  return new Hono()
    .get(GOOGLE_PATHS.setUp, (context) => context.redirect(setUp))
    .get(GOOGLE_PATHS.root, async (context) =>
      context.redirect(
        (await isEnrolled())
          ? coreSettingsUrl(coreUrl, { place: 'sources', appId: 'google' })
          : appEndpointWith(coreUrl, CORE_PROTOCOL_PATHS.adminAppsPage, ENROLL_PARAM, appUrl),
      ),
    );
}
