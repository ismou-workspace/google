import type { ProviderCall, Providers, TypeProvider } from '@ismou-workspace/app-server';
import { HTTPException } from 'hono/http-exception';
import type { GoogleConnectionService } from './google-connection.service';
import type { GoogleService } from './google-services';

/**
 * The owner turned the service off in the bridge. A 409, never a 404: the core would take the
 * entity for gone and drop its shares, which stay for when the service is on again.
 */
const turnedOff = () => new HTTPException(409, { message: 'Turned off in Google’s settings.' });

/**
 * The providers of one service (Drive, Calendar, Contacts), as the account's choice in the
 * bridge has them: `active` only while the account's link brings the service (linked, on,
 * granted by Google), so other apps stop showing it as the account's; turned off, lists are
 * empty, and everything else is a 409. Without a link, the providers answer as they always did.
 */
export function providersOfService(
  service: GoogleService,
  providers: Providers,
  connections: Pick<GoogleConnectionService, 'serviceActive' | 'serviceTurnedOff'>,
): Providers {
  const off = (call: ProviderCall) => connections.serviceTurnedOff(call.ownerId, service);
  const guarded =
    <Args extends unknown[], Result>(handler: (call: ProviderCall, ...args: Args) => Result) =>
    (call: ProviderCall, ...args: Args): Result => {
      if (off(call)) throw turnedOff();
      return handler(call, ...args);
    };

  return Object.fromEntries(
    Object.entries(providers).map(([typeId, provider]): [string, TypeProvider] => [
      typeId,
      {
        active: (call) => connections.serviceActive(call.ownerId, service),
        // Through a share too: the owner's choice holds for everyone.
        list: async (call, params) => (off(call) ? [] : provider.list(call, params)),
        read: guarded(provider.read),
        ...(provider.create && { create: guarded(provider.create) }),
        ...(provider.update && { update: guarded(provider.update) }),
        ...(provider.delete && { delete: guarded(provider.delete) }),
        ...(provider.contains && { contains: guarded(provider.contains) }),
        ...(provider.ancestors && { ancestors: guarded(provider.ancestors) }),
        ...(provider.operations && {
          operations: Object.fromEntries(
            Object.entries(provider.operations).map(([name, operation]) => [
              name,
              guarded(operation),
            ]),
          ),
        }),
        ...(provider.tools && {
          tools: Object.fromEntries(
            Object.entries(provider.tools).map(([name, tool]) => [name, guarded(tool)]),
          ),
        }),
      },
    ]),
  );
}
