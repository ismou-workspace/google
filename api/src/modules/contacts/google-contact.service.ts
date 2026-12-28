import type { ContactFields, ContactFieldsPatch } from '@ismou-workspace/contacts-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import type { GoogleApiGateway } from '../connections/google-api.gateway';
import {
  contactEntityOf,
  contactOf,
  type GooglePerson,
  isStarred,
  membershipsOf,
  PERSON_FIELDS,
  personOf,
  personPatchOf,
  personPathOf,
} from './google-person.mapper';

const PEOPLE_API = 'https://people.googleapis.com/v1';
/** The most connections Google gives per page. */
const PAGE_SIZE = 1000;

export interface GoogleContactServiceOptions {
  google: Pick<GoogleApiGateway, 'request' | 'requestLinked'>;
}

/** The owner's Google contacts, as the operations and tools of `contacts.contact` need them. */
export function createGoogleContactService({ google }: GoogleContactServiceOptions) {
  const personUrl = (contactId: string, query: Record<string, string> = {}) =>
    `${PEOPLE_API}/${personPathOf(contactId)}?${new URLSearchParams(query)}`;

  /** Without a linked Google account: a 409, never a 404 (the core would drop its shares). */
  const find = (ownerId: string, contactId: string) =>
    google.requestLinked<GooglePerson>(
      ownerId,
      personUrl(contactId, { personFields: PERSON_FIELDS }),
    );

  async function write(
    ownerId: string,
    contactId: string,
    { etag }: GooglePerson,
    parts: readonly string[],
    body: object,
  ) {
    const query = new URLSearchParams({
      updatePersonFields: parts.join(','),
      personFields: PERSON_FIELDS,
    });
    return google.requestLinked<GooglePerson>(
      ownerId,
      `${PEOPLE_API}/${personPathOf(contactId)}:updateContact?${query}`,
      { method: 'PATCH', body: JSON.stringify({ etag, ...body }) },
    );
  }

  return {
    async list(ownerId: string): Promise<GooglePerson[]> {
      const people: GooglePerson[] = [];
      let pageToken: string | undefined;
      do {
        const query = new URLSearchParams({
          personFields: PERSON_FIELDS,
          pageSize: String(PAGE_SIZE),
          ...(pageToken && { pageToken }),
        });
        const page = await google.request<{ connections?: GooglePerson[]; nextPageToken?: string }>(
          ownerId,
          `${PEOPLE_API}/people/me/connections?${query}`,
        );
        if (!page) return [];
        people.push(...(page.body.connections ?? []));
        pageToken = page.body.nextPageToken;
      } while (pageToken);
      return people;
    },

    find,

    async read(ownerId: string, contactId: string, readerId: string): Promise<ProviderEntity> {
      return contactEntityOf(await find(ownerId, contactId), ownerId, readerId);
    },

    async create(ownerId: string, readerId: string, fields: ContactFields) {
      const query = new URLSearchParams({ personFields: PERSON_FIELDS });
      const created = await google.requestLinked<GooglePerson>(
        ownerId,
        `${PEOPLE_API}/people:createContact?${query}`,
        { method: 'POST', body: JSON.stringify(personOf(fields)) },
      );
      return contactEntityOf(created, ownerId, readerId);
    },

    async update(ownerId: string, contactId: string, readerId: string, patch: ContactFieldsPatch) {
      // Google updates a person of a known version only.
      const current = await find(ownerId, contactId);
      const { parts, body } = personPatchOf(patch, current, ownerId);
      if (parts.length === 0) return contactEntityOf(current, ownerId, readerId);
      return contactEntityOf(
        await write(ownerId, contactId, current, parts, body),
        ownerId,
        readerId,
      );
    },

    /** Sets Google's star, which is the owner's alone: whether it was set before. */
    async star(ownerId: string, contactId: string, readerId: string, starred: boolean) {
      if (readerId !== ownerId) {
        throw new HTTPException(403, { message: 'Only its owner can star it at Google.' });
      }
      const current = await find(ownerId, contactId);
      await write(ownerId, contactId, current, ['memberships'], {
        memberships: membershipsOf(current, starred),
      });
      return isStarred(current);
    },

    async remove(ownerId: string, contactId: string): Promise<void> {
      await google.requestLinked(
        ownerId,
        `${PEOPLE_API}/${personPathOf(contactId)}:deleteContact`,
        { method: 'DELETE' },
      );
    },

    contactOf: async (ownerId: string, contactId: string) =>
      contactOf(await find(ownerId, contactId), ownerId),
  };
}

export type GoogleContactService = ReturnType<typeof createGoogleContactService>;
