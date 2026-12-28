import { createSvgImageRoutes } from '@ismou-workspace/server-kit';
import { GOOGLE_PATHS } from '../../google.paths';
import { GOOGLE_SERVICE_PRESENTATIONS, GOOGLE_SERVICES } from '../connections/google-services';
import { SERVICE_LOGOS } from './service-logos';

/** By file name (`google-drive.svg`): the logo served there. */
const LOGOS = new Map(
  GOOGLE_SERVICES.map((service) => [
    GOOGLE_SERVICE_PRESENTATIONS[service].icon.slice('/icons/'.length),
    SERVICE_LOGOS[service],
  ]),
);

/**
 * The services' logos (`/icons/google-drive.svg`), which other apps show as the provider's where
 * the bridge provides them (its manifest's `providers`): public, like the app's own icon, and
 * revalidated on each use, so a release's new logo shows at once.
 */
export function createServiceIconRoutes() {
  return createSvgImageRoutes({
    path: GOOGLE_PATHS.serviceIcon,
    find: ({ file }) => LOGOS.get(file ?? ''),
  });
}
