import type { RequirePermissions } from '@ismou-workspace/app-server';
import { appEndpoint, coreSettingsUrl } from '@ismou-workspace/contracts';
import { createHttpOnlyCookie, type Logger } from '@ismou-workspace/server-kit';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { GOOGLE_PATHS } from '../../google.paths';
import {
  GOOGLE_LINK_TTL_MS,
  type GoogleConnectionService,
  isLinkExpired,
} from './google-connection.service';

export interface GoogleConnectionRoutesOptions {
  /** The bridge's public URL: Google's redirect lands there. */
  appUrl: string;
  /** Where the browser comes back to, once done at Google. */
  coreUrl: string;
  connectionService: GoogleConnectionService;
  requirePermissions: RequirePermissions;
  logger?: Logger;
}

/**
 * Linking the signed-in account's Google account: the browser goes to Google, and comes back
 * to the callback, in the browser that started (the state's cookie) and for the same account.
 * The callback always ends on the bridge's page in Settings, which says what went wrong.
 */
export function createGoogleConnectionRoutes({
  appUrl,
  coreUrl,
  connectionService,
  requirePermissions,
  logger,
}: GoogleConnectionRoutesOptions) {
  const linkCookie = createHttpOnlyCookie({
    owner: 'google',
    purpose: 'link',
    secure: new URL(appUrl).protocol === 'https:',
    ttlMs: GOOGLE_LINK_TTL_MS,
  });
  const signedIn = requirePermissions('account:read');
  const settings = (of?: 'link-expired' | 'link-refused' | 'link-failed') =>
    coreSettingsUrl(coreUrl, { place: 'sources', appId: 'google', ...(of && { of }) });

  const connect = new Hono().get(GOOGLE_PATHS.connect, signedIn, async (context) => {
    const { url, state } = await connectionService.startLink(context.get('current').account.id);
    linkCookie.write(context, state);
    return context.redirect(url);
  });

  const callback = new Hono()
    .get(GOOGLE_PATHS.callback, signedIn, async (context) => {
      const state = linkCookie.read(context);
      linkCookie.clear(context);
      if (context.req.query('error') === 'access_denied') {
        return context.redirect(settings('link-refused'));
      }
      // The redirect URI is the public one, whatever proxy sits in front.
      const { search } = new URL(context.req.url);
      const callbackUrl = new URL(appEndpoint(appUrl, `${GOOGLE_PATHS.callback}${search}`));
      await connectionService.finishLink(context.get('current').account.id, state, callbackUrl);
      return context.redirect(settings());
    })
    .onError((error, context) => {
      // No session any more: the link was started too long ago.
      const expired =
        isLinkExpired(error) || (error instanceof HTTPException && error.status === 401);
      if (!expired) logger?.warn({ err: error }, 'Google could not be linked');
      return context.redirect(settings(expired ? 'link-expired' : 'link-failed'));
    });

  return new Hono().route('/', connect).route('/', callback);
}
