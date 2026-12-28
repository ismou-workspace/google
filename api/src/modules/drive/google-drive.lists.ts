import type { ProviderCall } from '@ismou-workspace/app-server';
import {
  DRIVE_FILE_KINDS,
  DRIVE_FILES_DEFAULT_LIMIT,
  DRIVE_ITEM_TYPE_ID,
  DRIVE_SEARCH_DEFAULT_LIMIT,
  type DriveFamily,
  type DriveFileSort,
  DriveItemListParamsSchema,
} from '@ismou-workspace/drive-contracts';
import type { z } from 'zod';
import { unlessNotFound } from '../connections/google-api.gateway';
import { parseOrRefuse } from '../providing/provider-input';
import type { GoogleDriveGateway } from './google-drive.gateway';
import {
  comparable,
  EXPORTS,
  FOLDER_TYPE,
  familyOf,
  type GoogleFile,
  quoted,
} from './google-drive.mapper';
import { type GoogleDriveService, LIVE } from './google-drive.service';

type ListParams = z.output<typeof DriveItemListParamsSchema>;

const ORDERS: Readonly<Record<DriveFileSort, string>> = {
  updated: 'modifiedTime desc',
  name: 'name_natural',
  size: 'quotaBytesUsed desc',
};

/** The types Google knows each family by; a family it can't ask for is only checked after. */
function typesOf(family: DriveFamily): string[] | undefined {
  const exported = (...extensions: string[]) =>
    Object.entries(EXPORTS)
      .filter(([, { extension }]) => extensions.includes(extension))
      .map(([type]) => `mimeType = ${quoted(type)}`);
  const exactly = (types: readonly string[]) => types.map((type) => `mimeType = ${quoted(type)}`);
  switch (family) {
    case 'folder':
      return [`mimeType = ${quoted(FOLDER_TYPE)}`];
    case 'photo':
      return ["mimeType contains 'image/'", ...exported('png')];
    case 'video':
      return ["mimeType contains 'video/'"];
    case 'audio':
      return ["mimeType contains 'audio/'"];
    case 'pdf':
      return exactly(DRIVE_FILE_KINDS.pdf);
    case 'spreadsheet':
      return [...exactly(DRIVE_FILE_KINDS.spreadsheet), ...exported('xlsx')];
    case 'presentation':
      return [...exactly(DRIVE_FILE_KINDS.presentation), ...exported('pptx')];
    // Documents, archives, code and the rest are also told by their names.
    default:
      return undefined;
  }
}

/** A condition on the types of `families`; none when one of them can't be asked for. */
function familyCondition(families: readonly DriveFamily[] | undefined): string {
  if (!families?.length) return '';
  const types = families.map(typesOf);
  return types.every((found) => found !== undefined) ? ` and (${types.flat().join(' or ')})` : '';
}

export interface GoogleDriveListsOptions {
  drive: GoogleDriveGateway;
  service: GoogleDriveService;
}

/** What a list of `drive.item` answers from the owner's My Drive. */
export function createGoogleDriveLists({ drive, service }: GoogleDriveListsOptions) {
  /** Keeps what is asked for, and within a share what lies below the shared item. */
  function acceptor({ ownerId, within }: ProviderCall, families: ListParams['families']) {
    return async (file: GoogleFile) =>
      (!families?.length || families.includes(familyOf(file))) &&
      (!within || (await service.isWithin(ownerId, within.id, file.id)));
  }

  /** Names starting with the words, then holding them, then documents whose text does. */
  async function search(call: ProviderCall, { search = '', families, limit }: ListParams) {
    const { ownerId } = call;
    const max = limit ?? DRIVE_SEARCH_DEFAULT_LIMIT;
    const accept = acceptor(call, families);
    const tail = ` and ${LIVE}${familyCondition(families)}`;
    const [named, holding] = await Promise.all([
      drive.search(ownerId, `name contains ${quoted(search)}${tail}`, { limit: max, accept }),
      drive.search(ownerId, `fullText contains ${quoted(search)}${tail}`, {
        limit: max,
        accept,
        orderBy: null,
      }),
    ]);
    const wanted = comparable(search);
    const rank = ({ name }: GoogleFile) => {
      const compared = comparable(name);
      return compared.startsWith(wanted) ? 0 : compared.includes(wanted) ? 1 : 2;
    };
    const found = new Map([...(named ?? []), ...(holding ?? [])].map((file) => [file.id, file]));
    return [...found.values()].sort((left, right) => rank(left) - rank(right)).slice(0, max);
  }

  async function files(call: ProviderCall, { families, sort, before, limit }: ListParams) {
    const older =
      before && sort === 'updated'
        ? ` and modifiedTime < ${quoted(new Date(before).toISOString())}`
        : '';
    return drive.search(
      call.ownerId,
      `mimeType != ${quoted(FOLDER_TYPE)} and ${LIVE}${older}${familyCondition(families)}`,
      {
        limit: limit ?? DRIVE_FILES_DEFAULT_LIMIT,
        orderBy: ORDERS[sort],
        accept: acceptor(call, families),
      },
    );
  }

  async function found(call: ProviderCall, params: ListParams): Promise<GoogleFile[] | undefined> {
    const { ownerId, within } = call;
    const { folder, trashed } = params;
    if (params.search) return search(call, params);
    if (trashed) {
      // Google doesn't say who trashed what: through a share, the trash lists nothing.
      if (within) return [];
      return (await drive.search(ownerId, 'trashed = true'))?.filter(
        ({ explicitlyTrashed }) => explicitlyTrashed,
      );
    }
    if (params.files) return files(call, params);
    if (folder) {
      if (within && !(await service.isWithin(ownerId, within.id, folder))) return [];
      return drive.search(ownerId, `${quoted(folder)} in parents and ${LIVE}`);
    }
    if (within) {
      // A shared item: itself only, while it still exists.
      const shared = await unlessNotFound(drive.find(ownerId, within.id));
      return shared && !shared.trashed ? [shared] : [];
    }
    return drive.search(ownerId, `'root' in parents and ${LIVE}`);
  }

  return async (call: ProviderCall, params: Record<string, string>) => {
    const asked = parseOrRefuse(DriveItemListParamsSchema, params);
    // Lists go to every share of the account: what lies out of this one's reach is nothing.
    if (call.within && call.within.type !== DRIVE_ITEM_TYPE_ID) return [];
    return service.entities(call.ownerId, (await found(call, asked)) ?? []);
  };
}
