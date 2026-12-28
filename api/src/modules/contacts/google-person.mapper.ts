import { createHash } from 'node:crypto';
import {
  CONTACT_ADDRESS_TYPES,
  CONTACT_DATE_TYPES,
  CONTACT_EMAIL_TYPES,
  CONTACT_PHONE_TYPES,
  CONTACT_RELATION_TYPES,
  CONTACT_WEBSITE_TYPES,
  type Contact,
  type ContactFields,
  type ContactFieldsPatch,
  contactFullName,
} from '@ismou-workspace/contacts-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { z } from 'zod';

interface GoogleDate {
  year?: number;
  month?: number;
  day?: number;
}

/** A value of a person, typed: Google's types are free words, a few of them known. */
interface Typed {
  type?: string;
}

/** A person of Google's People API, as far as a contact goes. */
export interface GooglePerson {
  resourceName: string;
  etag?: string;
  names?: {
    honorificPrefix?: string;
    givenName?: string;
    middleName?: string;
    familyName?: string;
    honorificSuffix?: string;
    phoneticGivenName?: string;
    phoneticMiddleName?: string;
    phoneticFamilyName?: string;
    displayName?: string;
  }[];
  nicknames?: { value?: string }[];
  emailAddresses?: ({ value?: string } & Typed)[];
  phoneNumbers?: ({ value?: string } & Typed)[];
  addresses?: ({
    streetAddress?: string;
    extendedAddress?: string;
    poBox?: string;
    city?: string;
    region?: string;
    postalCode?: string;
    country?: string;
  } & Typed)[];
  organizations?: { name?: string; department?: string; title?: string }[];
  birthdays?: { date?: GoogleDate }[];
  events?: ({ date?: GoogleDate } & Typed)[];
  urls?: ({ value?: string } & Typed)[];
  relations?: ({ person?: string } & Typed)[];
  biographies?: { value?: string; contentType?: string }[];
  memberships?: { contactGroupMembership?: { contactGroupResourceName?: string } }[];
  metadata?: { sources?: { updateTime?: string }[] };
}

/** What the bridge reads of a person, and writes back. */
export const PERSON_FIELDS =
  'names,nicknames,emailAddresses,phoneNumbers,addresses,organizations,birthdays,events,urls,relations,biographies,memberships,metadata';
const RESOURCE_PREFIX = 'people/';

/** Google's groups a contact belongs to: every contact, and the starred ones. */
const MY_CONTACTS = 'contactGroups/myContacts';
const STARRED = 'contactGroups/starred';

/** The contact's id: its resource name without `people/` (an id fits in a path). */
export const contactIdOf = (resourceName: string) => resourceName.slice(RESOURCE_PREFIX.length);

/** The person's path in Google's People API (its resource name, the id escaped). */
export const personPathOf = (contactId: string) =>
  `${RESOURCE_PREFIX}${encodeURIComponent(contactId)}`;

/** Where Google Contacts shows a person. */
export const googleContactUrl = (contactId: string) =>
  `https://contacts.google.com/person/${encodeURIComponent(contactId)}`;

/**
 * The seed of the face drawn for a Google contact: Google's photos stay at Google (an avatar is
 * never an outside URL), so each contact gets a stable face from its resource name.
 */
function avatarSeedOf(resourceName: string): string {
  const hex = createHash('sha256').update(resourceName).digest('hex');
  // Shaped as a UUID v4 (version and variant nibbles set).
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

/** Google's date as the contract's: `YYYY-MM-DD`, or `--MM-DD` without a year. */
function dateOf(date: GoogleDate | undefined): string | null {
  if (!date?.month || !date.day) return null;
  const year = date.year ? pad(date.year, 4) : '-';
  return `${year}-${pad(date.month)}-${pad(date.day)}`;
}

function googleDateOf(date: string | null): GoogleDate | undefined {
  const match = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(date ?? '');
  if (!match) return undefined;
  const [, year, month, day] = match;
  return { ...(year !== '-' && { year: Number(year) }), month: Number(month), day: Number(day) };
}

/** Where Google's words for a type differ from the contract's. */
const GOOGLE_TYPES: Record<string, string> = { homepage: 'homePage' };
const CONTRACT_TYPES: Record<string, string> = { homePage: 'homepage' };

/**
 * A type of Google, as the contract's: one it knows, or `custom` with Google's words; none
 * given, `fallback`.
 */
function typeOf<Type extends string>(
  known: readonly Type[],
  fallback: Type,
  googleType: string | undefined,
): { type: Type; label: string | null } {
  if (!googleType) return { type: fallback, label: null };
  const type = (CONTRACT_TYPES[googleType] ?? googleType) as Type;
  if (type !== 'custom' && known.includes(type)) return { type, label: null };
  return { type: 'custom' as Type, label: googleType };
}

/** The contract's type, in Google's words (a custom type's own words). */
function googleTypeOf({ type, label }: { type: string; label: string | null }): string {
  if (type === 'custom') return label ?? 'other';
  return GOOGLE_TYPES[type] ?? type;
}

const text = (value: string | undefined) => value?.trim() || null;
const isEmail = (value: string) => z.email().safeParse(value).success;

/**
 * A Google person, as a contact of the owner (whose Google it is): created there by the owner,
 * through Google. The star is the owner's own: only they read it as their favourite.
 */
export function contactOf(person: GooglePerson, ownerId: string, readerId = ownerId): Contact {
  const name = person.names?.[0];
  const organization = person.organizations?.[0];
  // An address the contract refuses is left out rather than failing the whole contact.
  const emails = (person.emailAddresses ?? []).flatMap(({ value, type }) =>
    value && isEmail(value)
      ? [{ address: value, ...typeOf(CONTACT_EMAIL_TYPES, 'other', type) }]
      : [],
  );
  const phones = (person.phoneNumbers ?? []).flatMap(({ value, type }) =>
    value ? [{ number: value, ...typeOf(CONTACT_PHONE_TYPES, 'other', type) }] : [],
  );
  const firstName = name?.givenName ?? name?.displayName ?? '';
  const lastName = name?.givenName ? (name.familyName ?? '') : '';
  return {
    prefix: text(name?.honorificPrefix),
    firstName,
    middleName: text(name?.middleName),
    lastName,
    fullName: contactFullName({ firstName, lastName }),
    suffix: text(name?.honorificSuffix),
    nickname: text(person.nicknames?.[0]?.value),
    phoneticFirstName: text(name?.phoneticGivenName),
    phoneticMiddleName: text(name?.phoneticMiddleName),
    phoneticLastName: text(name?.phoneticFamilyName),
    emails,
    phones,
    addresses: (person.addresses ?? []).map((address) => ({
      street: text(address.streetAddress),
      poBox: text(address.poBox),
      // Google's second line ("Apartment 4"): the closest part of the contract's.
      neighborhood: text(address.extendedAddress),
      city: text(address.city),
      region: text(address.region),
      postalCode: text(address.postalCode),
      country: text(address.country),
      ...typeOf(CONTACT_ADDRESS_TYPES, 'other', address.type),
    })),
    company: text(organization?.name),
    department: text(organization?.department),
    jobTitle: text(organization?.title),
    birthday: dateOf(person.birthdays?.find((birthday) => dateOf(birthday.date))?.date),
    dates: (person.events ?? []).flatMap(({ date, type }) => {
      const value = dateOf(date);
      return value ? [{ date: value, ...typeOf(CONTACT_DATE_TYPES, 'other', type) }] : [];
    }),
    websites: (person.urls ?? []).flatMap(({ value, type }) =>
      value ? [{ url: value, ...typeOf(CONTACT_WEBSITE_TYPES, 'other', type) }] : [],
    ),
    relations: (person.relations ?? []).flatMap(({ person: relative, type }) =>
      relative ? [{ name: relative, ...typeOf(CONTACT_RELATION_TYPES, 'relative', type) }] : [],
    ),
    note: text(person.biographies?.[0]?.value),
    favorite: readerId === ownerId && groupsOf(person).includes(STARRED),
    avatar: { kind: 'generated', seed: avatarSeedOf(person.resourceName) },
    createdBy: { accountId: ownerId, appId: 'google' },
  };
}

/** The contact groups the person belongs to. */
function groupsOf(person: Pick<GooglePerson, 'memberships'>): string[] {
  return (person.memberships ?? []).flatMap(
    ({ contactGroupMembership }) => contactGroupMembership?.contactGroupResourceName ?? [],
  );
}

/** A Google person, in the envelope a provider answers (Google keeps no creation date). */
export function contactEntityOf(
  person: GooglePerson,
  ownerId: string,
  readerId = ownerId,
): ProviderEntity {
  const id = contactIdOf(person.resourceName);
  const updateTime = person.metadata?.sources?.[0]?.updateTime;
  return {
    id,
    parentId: null,
    url: googleContactUrl(id),
    createdAt: null,
    updatedAt: updateTime ? new Date(updateTime).toISOString() : null,
    data: contactOf(person, ownerId, readerId),
  };
}

const membership = (group: string) => ({
  contactGroupMembership: { contactGroupResourceName: group },
});

/** A contact's fields, as Google's person (every field the bridge writes, empty ones cleared). */
export function personOf(fields: ContactFields): Omit<GooglePerson, 'resourceName'> {
  const birthday = googleDateOf(fields.birthday);
  return {
    names: [
      {
        honorificPrefix: fields.prefix ?? '',
        givenName: fields.firstName,
        middleName: fields.middleName ?? '',
        familyName: fields.lastName,
        honorificSuffix: fields.suffix ?? '',
        phoneticGivenName: fields.phoneticFirstName ?? '',
        phoneticMiddleName: fields.phoneticMiddleName ?? '',
        phoneticFamilyName: fields.phoneticLastName ?? '',
      },
    ],
    nicknames: fields.nickname ? [{ value: fields.nickname }] : [],
    emailAddresses: fields.emails.map((email) => ({
      value: email.address,
      type: googleTypeOf(email),
    })),
    phoneNumbers: fields.phones.map((phone) => ({
      value: phone.number,
      type: googleTypeOf(phone),
    })),
    addresses: fields.addresses.map((address) => ({
      streetAddress: address.street ?? '',
      extendedAddress: address.neighborhood ?? '',
      poBox: address.poBox ?? '',
      city: address.city ?? '',
      region: address.region ?? '',
      postalCode: address.postalCode ?? '',
      country: address.country ?? '',
      type: googleTypeOf(address),
    })),
    organizations:
      fields.company || fields.department || fields.jobTitle
        ? [
            {
              name: fields.company ?? '',
              department: fields.department ?? '',
              title: fields.jobTitle ?? '',
            },
          ]
        : [],
    birthdays: birthday ? [{ date: birthday }] : [],
    events: fields.dates.flatMap((event) => {
      const date = googleDateOf(event.date);
      return date ? [{ date, type: googleTypeOf(event) }] : [];
    }),
    urls: fields.websites.map((website) => ({
      value: website.url,
      type: googleTypeOf(website),
    })),
    relations: fields.relations.map((relation) => ({
      person: relation.name,
      type: googleTypeOf(relation),
    })),
    biographies: fields.note ? [{ value: fields.note, contentType: 'TEXT_PLAIN' }] : [],
    memberships: [membership(MY_CONTACTS)],
  };
}

/** The part of a Google person each field of a contact is written in. */
const PERSON_PARTS: Readonly<Record<keyof ContactFields, keyof ReturnType<typeof personOf>>> = {
  prefix: 'names',
  firstName: 'names',
  middleName: 'names',
  lastName: 'names',
  suffix: 'names',
  phoneticFirstName: 'names',
  phoneticMiddleName: 'names',
  phoneticLastName: 'names',
  nickname: 'nicknames',
  emails: 'emailAddresses',
  phones: 'phoneNumbers',
  addresses: 'addresses',
  company: 'organizations',
  department: 'organizations',
  jobTitle: 'organizations',
  birthday: 'birthdays',
  dates: 'events',
  websites: 'urls',
  relations: 'relations',
  note: 'biographies',
};

/**
 * A change of some fields, as Google's update: only the parts of the person they are written in,
 * so that what else it holds (another organization, what another program wrote) stays.
 */
export function personPatchOf(patch: ContactFieldsPatch, person: GooglePerson, ownerId: string) {
  const changed = Object.entries(patch).filter(([, value]) => value !== undefined);
  const merged = personOf({ ...contactOf(person, ownerId), ...Object.fromEntries(changed) });
  const [, ...otherOrganizations] = person.organizations ?? [];
  const parts = [...new Set(changed.map(([field]) => PERSON_PARTS[field as keyof ContactFields]))];
  const body = Object.fromEntries(
    parts.map((part) => [
      part,
      part === 'organizations'
        ? [...(merged.organizations ?? []), ...otherOrganizations]
        : merged[part],
    ]),
  );
  return { parts, body };
}

/** The person's groups, the star set or removed. */
export function membershipsOf(person: Pick<GooglePerson, 'memberships'>, starred: boolean) {
  const kept = groupsOf(person).filter((group) => group !== STARRED);
  return [...kept, ...(starred ? [STARRED] : [])].map(membership);
}

export const isStarred = (person: Pick<GooglePerson, 'memberships'>) =>
  groupsOf(person).includes(STARRED);
