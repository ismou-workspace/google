import type { ProviderCall, Providers, TypeProvider } from '@ismou-workspace/app-server';
import {
  CONTACT_OPERATIONS,
  CONTACT_TYPE_ID,
  type Contact,
  ContactInputSchema,
  ContactListParamsSchema,
  ContactPatchSchema,
  ContactStarSchema,
  contactSearchRank,
} from '@ismou-workspace/contacts-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { type GoogleApiGateway, unlessNotFound } from '../connections/google-api.gateway';
import { done, operationBody, parseInput, parseOrRefuse } from '../providing/provider-input';
import { createGoogleContactService } from './google-contact.service';
import { createGoogleContactTools } from './google-contact-tools';
import { contactEntityOf } from './google-person.mapper';

export interface GoogleContactProvidersOptions {
  google: Pick<GoogleApiGateway, 'request' | 'requestLinked'>;
}

/** Without a search, by name; with one, those whose names match first. */
function found(contacts: readonly ProviderEntity[], search: string | undefined, limit?: number) {
  return contacts
    .flatMap((entity) => {
      const data = entity.data as Contact;
      const rank = search ? contactSearchRank(data, search) : 0;
      return rank === undefined ? [] : [{ entity, rank, name: data.fullName }];
    })
    .sort((left, right) => left.rank - right.rank || left.name.localeCompare(right.name))
    .slice(0, limit)
    .map(({ entity }) => entity);
}

/**
 * The owner's Google contacts, provided as `contacts.contact`: read and changed at Google,
 * never copied. An account without a linked Google account has none. Their pictures stay at
 * Google (no `photo` or `avatar`), and a deleted contact can't be restored there (no `trash`).
 */
export function createGoogleContactProviders({ google }: GoogleContactProvidersOptions): Providers {
  const service = createGoogleContactService({ google });
  const read = ({ ownerId, actorId }: ProviderCall, contactId: string) =>
    service.read(ownerId, contactId, actorId);

  const provider: TypeProvider = {
    async list(call, params) {
      const { search, limit } = parseOrRefuse(ContactListParamsSchema, params);
      const { ownerId, actorId, within } = call;
      let contacts: ProviderEntity[] = [];
      if (!within) {
        contacts = (await service.list(ownerId)).map((person) =>
          contactEntityOf(person, ownerId, actorId),
        );
      } else if (within.type === CONTACT_TYPE_ID) {
        // A shared contact: itself only, while it still exists.
        const contact = await unlessNotFound(read(call, within.id));
        if (contact) contacts = [contact];
      }
      return found(contacts, search || undefined, limit);
    },

    read,

    async create({ ownerId, actorId }, _parentId, input) {
      const fields = await parseInput(ContactInputSchema, input);
      return service.create(ownerId, actorId, fields);
    },

    async update(call, contactId, { input }) {
      // A contact has no parent: there is nothing to move it to.
      if (!input) return read(call, contactId);
      const patch = await parseInput(ContactPatchSchema, input);
      return service.update(call.ownerId, contactId, call.actorId, patch);
    },

    delete: ({ ownerId }, contactId) => service.remove(ownerId, contactId),

    operations: {
      [CONTACT_OPERATIONS.star]: async ({ ownerId, actorId }, contactId, request) => {
        const { favorite } = await operationBody(ContactStarSchema, request);
        await service.star(ownerId, contactId, actorId, favorite);
        return done();
      },
    },

    tools: createGoogleContactTools(service),
  };

  return { [CONTACT_TYPE_ID]: provider };
}
