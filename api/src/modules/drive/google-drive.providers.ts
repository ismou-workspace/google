import type { ProviderCall, ProviderInput, Providers } from '@ismou-workspace/app-server';
import {
  CHANGE_LIMITS,
  MAX_STORED_FILE_BYTES,
  type ProviderEntity,
} from '@ismou-workspace/contracts';
import {
  DRIVE_FILE_PART,
  DRIVE_ITEM_OPERATIONS,
  DRIVE_ITEM_TYPE_ID,
  DRIVE_SEARCH_LIMIT,
  type DriveItemAncestors,
  type DriveItemCopyResult,
  DriveItemCopySchema,
  DriveItemListParamsSchema,
  DriveItemUpdateSchema,
  FolderCreationSchema,
  MAX_COPIED_ITEMS,
} from '@ismou-workspace/drive-contracts';
import { uploadTooLarge } from '@ismou-workspace/server-kit';
import { HTTPException } from 'hono/http-exception';
import {
  type GoogleApiGateway,
  isMissingScope,
  unlessNotFound,
} from '../connections/google-api.gateway';
import { parseOrRefuse } from '../providing/provider-input';
import {
  DRIVE_API,
  DRIVE_UPLOAD_API,
  fileUrl,
  folderRef,
  type GoogleDriveGateway,
} from './google-drive.gateway';
import {
  comparable,
  downloadNameOf,
  driveEntityOf,
  exportOf,
  FILE_FIELDS,
  FOLDER_TYPE,
  freeNameOf,
  type GoogleFile,
  isFolder,
  isGoogleDocument,
  quoted,
} from './google-drive.mapper';

/** What browsers may render by themselves: anything else is downloaded, as bytes of no type. */
const INLINE_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'video/mp4',
  'video/webm',
  'video/ogg',
  'application/pdf',
];

const MULTIPART = 'multipart/form-data';

export interface GoogleDriveProvidersOptions {
  google: Pick<GoogleApiGateway, 'request' | 'requestLinked' | 'respondLinked'>;
  drive: GoogleDriveGateway;
}

/** Operations read with GET, change with POST (PUT replaces): anything else is refused. */
function expectMethod(request: Request, method: 'GET' | 'POST' | 'PUT') {
  if (request.method !== method) {
    throw new HTTPException(405, { message: `This operation takes a ${method}.` });
  }
}

/** RFC 6266: a plain ASCII fallback, then the exact UTF-8 name for the browsers reading it. */
function contentDisposition(disposition: 'inline' | 'attachment', name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** The file of a multipart body (a creation, a new version), within the core storage's size. */
function fileOf(form: FormData): File {
  const file = form.get(DRIVE_FILE_PART);
  if (!(file instanceof File)) {
    throw new HTTPException(400, { message: `Send the file in a "${DRIVE_FILE_PART}" part.` });
  }
  if (file.size > MAX_STORED_FILE_BYTES) throw uploadTooLarge(MAX_STORED_FILE_BYTES);
  return file;
}

const nameTaken = (name: string) =>
  new HTTPException(409, { message: `An item named “${name}” is already there.` });

/** A query's condition on what lies outside the trash, or what was trashed. */
const LIVE = 'trashed = false';

/**
 * The owner's Google Drive (My Drive), provided as `drive.item`: read and changed at Google,
 * never copied. Folders are Google's; Google's own documents (Docs, Sheets, Slides, Drawings)
 * read as the Office file (or the picture) they export to, and can't take a new version from
 * here. An account without a linked Google account has no drive; one linked before the bridge
 * reached Google Drive has none either, until linked again.
 */
export function createGoogleDriveProviders({
  google,
  drive,
}: GoogleDriveProvidersOptions): Providers {
  /** The files as entities: whether each folder holds folders, its parent in platform terms. */
  async function entitiesOf(ownerId: string, files: GoogleFile[]): Promise<ProviderEntity[]> {
    if (files.length === 0) return [];
    const folderIds = files.filter(isFolder).map(({ id }) => id);
    const [rootId, holding] = await Promise.all([
      drive.rootId(ownerId),
      drive.foldersHolding(ownerId, folderIds),
    ]);
    return files.map((file) =>
      driveEntityOf(file, { ownerId, rootId, hasFolders: holding.has(file.id) }),
    );
  }

  const entityOf = async (ownerId: string, file: GoogleFile) =>
    (await entitiesOf(ownerId, [file]))[0] as ProviderEntity;

  /** Whether `itemId` is `ancestorId` or lies below it. */
  async function isWithin(ownerId: string, ancestorId: string, itemId: string) {
    if (itemId === ancestorId) return true;
    const file = await unlessNotFound(drive.find(ownerId, itemId));
    if (!file) return false;
    const ancestors = await drive.ancestorsOf(ownerId, file, await drive.rootId(ownerId));
    return ancestors.some(({ id }) => id === ancestorId);
  }

  /** The folder an item goes in, `null` for the top of My Drive: a folder, not a file. */
  async function folderOf(ownerId: string, folderId: string | null): Promise<string | null> {
    if (folderId === null) return null;
    const folder = await drive.find(ownerId, folderId);
    if (!isFolder(folder) || folder.trashed) {
      throw new HTTPException(400, { message: 'Items go in a folder outside the trash.' });
    }
    return folderId;
  }

  /** A name free in the folder: the name itself, or "name (2).ext". */
  async function freeName(
    ownerId: string,
    folderId: string | null,
    name: string,
    { folder = false, except }: { folder?: boolean; except?: string } = {},
  ) {
    const siblings = await drive.namesLike(ownerId, folderId, name);
    const taken = siblings.filter(({ id }) => id !== except).map((sibling) => sibling.name);
    return freeNameOf(name, taken, folder);
  }

  /** Refuses a name another live item of the folder holds already (whatever the case). */
  async function assertNameFree(
    ownerId: string,
    folderId: string | null,
    name: string,
    except?: string,
  ) {
    const siblings = await drive.namesLike(ownerId, folderId, name);
    const clash = siblings.find(
      (sibling) => sibling.id !== except && comparable(sibling.name) === comparable(name),
    );
    if (clash) throw nameTaken(name);
  }

  /**
   * Sends a file's bytes with Google's resumable upload: a new file (`POST`, its metadata) or
   * a new version of one (`PATCH`, its id). Answers the file's id.
   */
  async function upload(
    ownerId: string,
    file: Blob,
    contentType: string,
    target: { method: 'POST'; metadata: object } | { method: 'PATCH'; fileId: string },
  ): Promise<string> {
    const path =
      target.method === 'POST'
        ? `${DRIVE_UPLOAD_API}/files`
        : `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(target.fileId)}`;
    const session = await google.respondLinked(
      ownerId,
      `${path}?${new URLSearchParams({ uploadType: 'resumable', fields: 'id' })}`,
      {
        method: target.method,
        headers: {
          'x-upload-content-type': contentType,
          'x-upload-content-length': String(file.size),
        },
        body: JSON.stringify(target.method === 'POST' ? target.metadata : {}),
      },
    );
    const location = session.headers.get('location');
    if (!location) throw new HTTPException(502, { message: 'Google gave no place to upload to.' });
    const sent = await google.respondLinked(ownerId, location, {
      method: 'PUT',
      headers: { 'content-type': contentType },
      body: file,
    });
    const { id } = (await sent.json()) as { id: string };
    return id;
  }

  async function createFolderAt(ownerId: string, parentId: string | null, name: string) {
    return google.requestLinked<GoogleFile>(
      ownerId,
      `${DRIVE_API}/files?${new URLSearchParams({ fields: FILE_FIELDS })}`,
      {
        method: 'POST',
        body: JSON.stringify({ name, mimeType: FOLDER_TYPE, parents: [folderRef(parentId)] }),
      },
    );
  }

  /** A trashed item, or a live one: what lies in a trashed folder is in the trash too. */
  async function live(ownerId: string, itemId: string): Promise<GoogleFile> {
    const file = await drive.find(ownerId, itemId);
    if (file.trashed) throw new HTTPException(409, { message: `“${file.name}” is in the trash.` });
    return file;
  }

  /**
   * Copies an item into a folder (or the top of My Drive), folders with everything live below
   * them: Google copies files, folders are made again. At most `MAX_COPIED_ITEMS` items.
   */
  async function copy(ownerId: string, item: GoogleFile, folderId: string | null) {
    let budget = MAX_COPIED_ITEMS;
    async function copyInto(source: GoogleFile, into: string | null): Promise<string> {
      budget -= 1;
      if (budget < 0) {
        throw new HTTPException(413, {
          message: `A copy makes at most ${MAX_COPIED_ITEMS} items.`,
        });
      }
      const folder = isFolder(source);
      const name = await freeName(ownerId, into, source.name, { folder });
      if (!folder) {
        const copied = await google.requestLinked<{ id: string }>(
          ownerId,
          `${DRIVE_API}/files/${encodeURIComponent(source.id)}/copy?fields=id`,
          { method: 'POST', body: JSON.stringify({ name, parents: [folderRef(into)] }) },
        );
        return copied.id;
      }
      const children =
        (await drive.search(ownerId, `${quoted(source.id)} in parents and ${LIVE}`)) ?? [];
      const made = await createFolderAt(ownerId, into, name);
      for (const child of children) await copyInto(child, made.id);
      return made.id;
    }
    return copyInto(item, folderId);
  }

  async function create(call: ProviderCall, parentId: string | null, input: ProviderInput) {
    const { ownerId } = call;
    if (input.contentType?.startsWith(MULTIPART)) {
      const file = fileOf(await input.formData());
      const folderId = await folderOf(ownerId, parentId);
      const name = await freeName(ownerId, folderId, file.name);
      const contentType = file.type || 'application/octet-stream';
      const id = await upload(ownerId, file, contentType, {
        method: 'POST',
        metadata: { name, mimeType: contentType, parents: [folderRef(folderId)] },
      });
      return entityOf(ownerId, await drive.find(ownerId, id));
    }
    const { name, ifExists } = parseOrRefuse(FolderCreationSchema, await input.json());
    const folderId = await folderOf(ownerId, parentId);
    const siblings = await drive.namesLike(ownerId, folderId, name);
    const existing = siblings.find((sibling) => comparable(sibling.name) === comparable(name));
    if (existing) {
      if (ifExists !== 'reuse' || !isFolder(existing)) throw nameTaken(name);
      return entityOf(ownerId, await drive.find(ownerId, existing.id));
    }
    return entityOf(ownerId, await createFolderAt(ownerId, folderId, name));
  }

  /** What a list answers: a search, the trash, a folder's items, or the top of the reach. */
  async function list(call: ProviderCall, params: Record<string, string>) {
    const { folder, search, trashed } = parseOrRefuse(DriveItemListParamsSchema, params);
    const { ownerId, within } = call;
    // Lists go to every share of the account: what lies out of this one's reach is nothing.
    if (within && within.type !== DRIVE_ITEM_TYPE_ID) return [];

    let files: GoogleFile[] | undefined;
    if (search) {
      const words = `name contains ${quoted(search)} and ${LIVE}`;
      files = await drive.search(ownerId, words, { limit: DRIVE_SEARCH_LIMIT });
      if (files && within) {
        const inside = await Promise.all(
          files.map((file) => isWithin(ownerId, within.id, file.id)),
        );
        files = files.filter((_, index) => inside[index]);
      }
    } else if (trashed) {
      // Google doesn't say who trashed what: through a share, the trash lists nothing.
      if (within) return [];
      files = (await drive.search(ownerId, 'trashed = true'))?.filter(
        ({ explicitlyTrashed }) => explicitlyTrashed,
      );
    } else if (folder) {
      if (within && !(await isWithin(ownerId, within.id, folder))) return [];
      files = await drive.search(ownerId, `${quoted(folder)} in parents and ${LIVE}`);
    } else if (within) {
      // A shared item: itself only, while it still exists.
      const shared = await unlessNotFound(drive.find(ownerId, within.id));
      files = shared && !shared.trashed ? [shared] : [];
    } else {
      files = await drive.search(ownerId, `'root' in parents and ${LIVE}`);
    }
    return entitiesOf(ownerId, files ?? []);
  }

  return {
    [DRIVE_ITEM_TYPE_ID]: {
      async list(call, params) {
        try {
          return await list(call, params);
        } catch (error) {
          // Linked before the bridge reached Google Drive: no drive, until linked again.
          if (isMissingScope(error)) return [];
          throw error;
        }
      },

      // Without a linked Google account: a 409, never a 404 (the core would drop its shares).
      read: async ({ ownerId }, itemId) => entityOf(ownerId, await drive.find(ownerId, itemId)),

      contains: async ({ ownerId }, ancestor, itemId) =>
        ancestor.type === DRIVE_ITEM_TYPE_ID && isWithin(ownerId, ancestor.id, itemId),

      // Live updates: the folders a change lies within, one light read a folder.
      ancestors: async ({ ownerId }, itemId) =>
        (await drive.parentIds(ownerId, itemId, CHANGE_LIMITS.ancestors)).map((id) => ({
          type: DRIVE_ITEM_TYPE_ID,
          id,
        })),

      create,

      async update({ ownerId }, itemId, { parentId, input }) {
        const change: { name?: string; root?: true } = input
          ? parseOrRefuse(DriveItemUpdateSchema, await input.json())
          : {};
        const file = await live(ownerId, itemId);
        const rootId = await drive.rootId(ownerId);
        const current = file.parents?.[0];
        const moving = change.root || parentId !== undefined;
        const target = change.root ? null : (parentId ?? null);
        const into = moving ? await folderOf(ownerId, target) : undefined;
        const name = change.name ?? file.name;
        const holder = into !== undefined ? into : current === rootId ? null : (current ?? null);
        if (moving || comparable(name) !== comparable(file.name)) {
          await assertNameFree(ownerId, holder, name, itemId);
        }
        const query = new URLSearchParams({ fields: FILE_FIELDS });
        if (into !== undefined) {
          query.set('addParents', folderRef(into));
          if (file.parents?.length) query.set('removeParents', file.parents.join(','));
        }
        const updated = await google.requestLinked<GoogleFile>(
          ownerId,
          `${DRIVE_API}/files/${encodeURIComponent(itemId)}?${query}`,
          { method: 'PATCH', body: JSON.stringify(change.name ? { name } : {}) },
        );
        return entityOf(ownerId, updated);
      },

      async delete({ ownerId }, itemId) {
        await google.requestLinked(ownerId, fileUrl(itemId), { method: 'DELETE' });
      },

      operations: {
        [DRIVE_ITEM_OPERATIONS.content]: async ({ ownerId }, itemId, request) => {
          expectMethod(request, 'GET');
          const file = await drive.find(ownerId, itemId);
          if (isFolder(file)) throw new HTTPException(400, { message: 'A folder has no content.' });
          const exported = exportOf(file);
          if (!exported && isGoogleDocument(file)) {
            throw new HTTPException(409, {
              message: `“${file.name}” only opens at Google: it has no file to download.`,
            });
          }
          const url = exported
            ? `${DRIVE_API}/files/${encodeURIComponent(itemId)}/export?${new URLSearchParams({ mimeType: exported.contentType })}`
            : fileUrl(itemId, { alt: 'media' });
          const response = await google.respondLinked(ownerId, url, {
            headers: { accept: '*/*' },
          });
          const type = (exported?.contentType ?? file.mimeType).split(';')[0]?.trim() ?? '';
          const inline = INLINE_TYPES.includes(type);
          const headers = new Headers({
            'Content-Type': inline ? type : 'application/octet-stream',
            'Content-Disposition': contentDisposition(
              inline ? 'inline' : 'attachment',
              downloadNameOf(file),
            ),
            'Cache-Control': 'private, no-cache',
          });
          const length = response.headers.get('content-length');
          if (length) headers.set('Content-Length', length);
          return new Response(response.body, { headers });
        },

        [DRIVE_ITEM_OPERATIONS.thumbnail]: async ({ ownerId }, itemId, request) => {
          expectMethod(request, 'GET');
          const { thumbnailLink } = await google.requestLinked<{ thumbnailLink?: string }>(
            ownerId,
            fileUrl(itemId, { fields: 'thumbnailLink' }),
          );
          if (!thumbnailLink) throw new HTTPException(404, { message: 'No picture of it.' });
          const picture = await google.respondLinked(ownerId, thumbnailLink, {
            headers: { accept: 'image/*' },
          });
          return new Response(picture.body, {
            headers: {
              'Content-Type': picture.headers.get('content-type') ?? 'image/png',
              'Cache-Control': 'private, no-cache',
            },
          });
        },

        [DRIVE_ITEM_OPERATIONS.ancestors]: async ({ ownerId, within }, itemId, request) => {
          expectMethod(request, 'GET');
          const file = await drive.find(ownerId, itemId);
          const above = await drive.ancestorsOf(ownerId, file, await drive.rootId(ownerId));
          let ancestors = above.reverse();
          if (within) {
            // Within a share, they stop at the shared folder.
            const start = ancestors.findIndex(({ id }) => id === within.id);
            ancestors = start < 0 ? [] : ancestors.slice(start);
          }
          return Response.json({
            ancestors: ancestors.map(({ id, name }) => ({ id, name })),
          } satisfies DriveItemAncestors);
        },

        [DRIVE_ITEM_OPERATIONS.trash]: async ({ ownerId }, itemId, request) => {
          expectMethod(request, 'POST');
          await live(ownerId, itemId);
          await google.requestLinked(ownerId, fileUrl(itemId, { fields: 'id' }), {
            method: 'PATCH',
            body: JSON.stringify({ trashed: true }),
          });
          return new Response(null, { status: 204 });
        },

        [DRIVE_ITEM_OPERATIONS.restore]: async ({ ownerId }, itemId, request) => {
          expectMethod(request, 'POST');
          const file = await drive.find(ownerId, itemId);
          if (!file.explicitlyTrashed) {
            throw new HTTPException(409, {
              message: `“${file.name}” isn't an entry of the trash.`,
            });
          }
          const rootId = await drive.rootId(ownerId);
          const parentId = file.parents?.[0];
          const folderId = parentId === undefined || parentId === rootId ? null : parentId;
          if (folderId !== null && (await drive.find(ownerId, folderId)).trashed) {
            throw new HTTPException(409, {
              message: 'Its folder is in the trash: restore the folder first.',
            });
          }
          const name = await freeName(ownerId, folderId, file.name, {
            folder: isFolder(file),
            except: itemId,
          });
          await google.requestLinked(ownerId, fileUrl(itemId, { fields: 'id' }), {
            method: 'PATCH',
            body: JSON.stringify({ trashed: false, ...(name !== file.name && { name }) }),
          });
          return new Response(null, { status: 204 });
        },

        [DRIVE_ITEM_OPERATIONS.replaceContent]: async ({ ownerId }, itemId, request) => {
          expectMethod(request, 'PUT');
          if (!request.headers.get('content-type')?.startsWith(MULTIPART)) {
            throw new HTTPException(415, { message: 'Send the new version as multipart.' });
          }
          const file = await live(ownerId, itemId);
          if (isFolder(file)) throw new HTTPException(400, { message: 'A folder has no content.' });
          if (isGoogleDocument(file)) {
            throw new HTTPException(409, {
              message: `“${file.name}” is a Google document: change it at Google.`,
            });
          }
          const content = fileOf(await request.formData());
          // Its type is kept: a new version of the same file.
          await upload(ownerId, content, file.mimeType, { method: 'PATCH', fileId: itemId });
          return new Response(null, { status: 204 });
        },

        [DRIVE_ITEM_OPERATIONS.copy]: async ({ ownerId }, itemId, request) => {
          expectMethod(request, 'POST');
          const body: unknown = await request.json().catch(() => undefined);
          const { parentId } = parseOrRefuse(DriveItemCopySchema, body);
          const file = await live(ownerId, itemId);
          const folderId = await folderOf(ownerId, parentId);
          if (folderId !== null && (await isWithin(ownerId, itemId, folderId))) {
            throw new HTTPException(400, { message: 'A folder is not copied into itself.' });
          }
          const id = await copy(ownerId, file, folderId);
          return Response.json({ id } satisfies DriveItemCopyResult, { status: 201 });
        },
      },
    },
  };
}
