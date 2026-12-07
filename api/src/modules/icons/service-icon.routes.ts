import {
  GOOGLE_API_PATHS,
  GOOGLE_SERVICE_PRESENTATIONS,
  GOOGLE_SERVICES,
} from '@ismou-workspace/google-contracts';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { SERVICE_LOGOS } from './service-logos';

/** The logos change only with a release: other apps' pages may keep them a day. */
const ICON_CACHE_CONTROL = 'public, max-age=86400';

/** By file name (`google-drive.svg`): the logo served there. */
const LOGOS = new Map(
  GOOGLE_SERVICES.map((service) => [
    GOOGLE_SERVICE_PRESENTATIONS[service].icon.slice('/icons/'.length),
    SERVICE_LOGOS[service],
  ]),
);

/**
 * The services' logos (`/icons/google-drive.svg`), which other apps show as the provider's where
 * the bridge provides them (its manifest's `providers`): public, like the app's own icon.
 */
export function createServiceIconRoutes() {
  return new Hono().get(GOOGLE_API_PATHS.serviceIcon, (context) => {
    const logo = LOGOS.get(context.req.param('file'));
    if (!logo) throw new HTTPException(404, { message: 'Not found.' });
    return context.body(logo, 200, {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': ICON_CACHE_CONTROL,
    });
  });
}
