import type { ProviderCall } from '@ismou-workspace/app-server';
import { MAX_STORED_FILE_BYTES, type ProviderEntity } from '@ismou-workspace/contracts';
import { MAX_COPIED_ITEMS } from '@ismou-workspace/drive-contracts';
import { uploadTooLarge } from '@ismou-workspace/server-kit';
import { HTTPException } from 'hono/http-exception';
import {
  type GoogleApiGateway,
  transferSignal,
  unlessNotFound,
} from '../connections/google-api.gateway';
import {
  DRIVE_API,
  DRIVE_UPLOAD_API,
  fileUrl,
  folderRef,
  type GoogleDriveGateway,
} from './google-drive.gateway';
import {
  comparable,
  driveEntityOf,
  FILE_FIELDS,
  FOLDER_TYPE,
  folderFactsOf,
  freeNameOf,
  type GoogleFile,
  isFolder,
  parentIdOf,
  quoted,
} from './google-drive.mapper';

export interface GoogleDriveServiceOptions {
  google: Pick<GoogleApiGateway, 'request' | 'requestLinked' | 'respondLinked'>;
  drive: GoogleDriveGateway;
}

export const LIVE = 'trashed = false';

const nameTaken = (name: string) =>
  new HTTPException(409, { message: `An item named “${name}” is already there.` });

const outOfReach = () => new HTTPException(404, { message: 'Not found.' });

/** An item moved: where it was and where it is now (`null`: the top). */
export interface Move {
  item: string;
  from: string | null;
  to: string | null;
}

/**
 * What changes the owner's My Drive, for the operations and tools of `drive.item` alike. Every
 * item and folder a call names is checked to lie within its share.
 */
export function createGoogleDriveService({ google, drive }: GoogleDriveServiceOptions) {
  /** Whether `itemId` is `ancestorId` or lies below it. */
  async function isWithin(ownerId: string, ancestorId: string, itemId: string) {
    if (itemId === ancestorId) return true;
    const file = await unlessNotFound(drive.find(ownerId, itemId));
    if (!file) return false;
    const ancestors = await drive.ancestorsOf(ownerId, file, await drive.rootId(ownerId));
    return ancestors.some(({ id }) => id === ancestorId);
  }

  /** Refuses what a call through a share doesn't reach. */
  async function reach({ ownerId, within }: ProviderCall, itemId: string) {
    if (within && !(await isWithin(ownerId, within.id, itemId))) throw outOfReach();
  }

  /** The items as entities: what each folder holds, its parent in platform terms. */
  async function entities(
    ownerId: string,
    files: readonly GoogleFile[],
  ): Promise<ProviderEntity[]> {
    if (files.length === 0) return [];
    const [rootId, children] = await Promise.all([
      drive.rootId(ownerId),
      drive.childrenOf(
        ownerId,
        files.filter(isFolder).map(({ id }) => id),
      ),
    ]);
    return files.map((file) => {
      const held = children.get(file.id);
      return driveEntityOf(file, { ownerId, rootId, facts: held && folderFactsOf(held) });
    });
  }

  const entity = async (ownerId: string, file: GoogleFile) =>
    (await entities(ownerId, [file]))[0] as ProviderEntity;

  /** The item a call names: a 409 without a Google account, never a 404. */
  async function item(call: ProviderCall, itemId: string): Promise<GoogleFile> {
    await reach(call, itemId);
    return drive.find(call.ownerId, itemId);
  }

  /** A live item: what lies in a trashed folder is in the trash too. */
  async function live(call: ProviderCall, itemId: string): Promise<GoogleFile> {
    const file = await item(call, itemId);
    if (file.trashed) throw new HTTPException(409, { message: `“${file.name}” is in the trash.` });
    return file;
  }

  /** The folder an item goes in, `null` for the top of My Drive (the owner's alone). */
  async function folder(call: ProviderCall, folderId: string | null): Promise<string | null> {
    if (folderId === null) {
      if (call.within) throw outOfReach();
      return null;
    }
    await reach(call, folderId);
    const found = await drive.find(call.ownerId, folderId);
    if (!isFolder(found) || found.trashed) {
      throw new HTTPException(400, { message: 'Items go in a folder outside the trash.' });
    }
    return folderId;
  }

  /** A name free in the folder: the name itself, or "name (2).ext". */
  async function freeName(
    ownerId: string,
    folderId: string | null,
    name: string,
    { isDirectory = false, except }: { isDirectory?: boolean; except?: string } = {},
  ) {
    const siblings = await drive.namesLike(ownerId, folderId, name);
    const taken = siblings.filter(({ id }) => id !== except).map((sibling) => sibling.name);
    return freeNameOf(name, taken, isDirectory);
  }

  const makeFolder = (ownerId: string, parentId: string | null, name: string) =>
    google.requestLinked<GoogleFile>(
      ownerId,
      `${DRIVE_API}/files?${new URLSearchParams({ fields: FILE_FIELDS })}`,
      {
        method: 'POST',
        body: JSON.stringify({ name, mimeType: FOLDER_TYPE, parents: [folderRef(parentId)] }),
      },
    );

  /**
   * Sends a file's bytes with Google's resumable upload: a new file (`POST`, its metadata) or
   * a new version of one (`PATCH`, its id). Answers the file's id.
   */
  async function send(
    ownerId: string,
    file: Blob,
    contentType: string,
    target: { method: 'POST'; metadata: object } | { method: 'PATCH'; fileId: string },
  ): Promise<string> {
    if (file.size > MAX_STORED_FILE_BYTES) throw uploadTooLarge(MAX_STORED_FILE_BYTES);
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
      signal: transferSignal(),
    });
    const { id } = (await sent.json()) as { id: string };
    return id;
  }

  const patch = (
    ownerId: string,
    itemId: string,
    body: object,
    query: Record<string, string> = {},
  ) =>
    google.requestLinked<GoogleFile>(ownerId, fileUrl(itemId, { fields: FILE_FIELDS, ...query }), {
      method: 'PATCH',
      body: JSON.stringify(body),
    });

  /**
   * Renames or moves a live item. `parentId`: `null` the top, left out: it stays where it is.
   */
  async function update(
    call: ProviderCall,
    itemId: string,
    change: { name?: string | undefined; parentId?: string | null | undefined },
  ): Promise<{ file: GoogleFile; move: Move }> {
    const { ownerId } = call;
    const file = await live(call, itemId);
    const rootId = await drive.rootId(ownerId);
    const from = parentIdOf(file, rootId);
    const moving = change.parentId !== undefined;
    const to = change.parentId === undefined ? from : await folder(call, change.parentId);
    if (moving && to !== null && isFolder(file) && (await isWithin(ownerId, itemId, to))) {
      throw new HTTPException(400, { message: 'A folder is not moved into itself.' });
    }
    const name = change.name ?? file.name;
    if (moving || comparable(name) !== comparable(file.name)) {
      const siblings = await drive.namesLike(ownerId, to, name);
      const clash = siblings.find(
        (sibling) => sibling.id !== itemId && comparable(sibling.name) === comparable(name),
      );
      if (clash) throw nameTaken(name);
    }
    const query: Record<string, string> = {};
    if (moving) {
      query.addParents = folderRef(to);
      if (file.parents?.length) query.removeParents = file.parents.join(',');
    }
    const updated = await patch(ownerId, itemId, change.name ? { name } : {}, query);
    return { file: updated, move: { item: itemId, from, to } };
  }

  /**
   * Copies an item into a folder (or the top), folders with everything live below them: Google
   * copies files, folders are made again. At most `MAX_COPIED_ITEMS` items.
   */
  async function copyInto(ownerId: string, item: GoogleFile, folderId: string | null) {
    let budget = MAX_COPIED_ITEMS;
    async function into(source: GoogleFile, parent: string | null): Promise<string> {
      budget -= 1;
      if (budget < 0) {
        throw new HTTPException(413, {
          message: `A copy makes at most ${MAX_COPIED_ITEMS} items.`,
        });
      }
      const isDirectory = isFolder(source);
      const name = await freeName(ownerId, parent, source.name, { isDirectory });
      if (!isDirectory) {
        const copied = await google.requestLinked<{ id: string }>(
          ownerId,
          `${DRIVE_API}/files/${encodeURIComponent(source.id)}/copy?fields=id`,
          { method: 'POST', body: JSON.stringify({ name, parents: [folderRef(parent)] }) },
        );
        return copied.id;
      }
      const children =
        (await drive.search(ownerId, `${quoted(source.id)} in parents and ${LIVE}`)) ?? [];
      const made = await makeFolder(ownerId, parent, name);
      for (const child of children) await into(child, made.id);
      return made.id;
    }
    return into(item, folderId);
  }

  const remove = async (ownerId: string, itemId: string) => {
    await google.requestLinked(ownerId, fileUrl(itemId), { method: 'DELETE' });
  };

  return {
    isWithin,
    entities,
    entity,
    item,
    live,
    update,

    async createFolder(
      call: ProviderCall,
      parentId: string | null,
      name: string,
      ifExists: 'fail' | 'reuse',
    ): Promise<GoogleFile> {
      const folderId = await folder(call, parentId);
      const siblings = await drive.namesLike(call.ownerId, folderId, name);
      const existing = siblings.find((sibling) => comparable(sibling.name) === comparable(name));
      if (existing) {
        if (ifExists !== 'reuse' || !isFolder(existing)) throw nameTaken(name);
        return drive.find(call.ownerId, existing.id);
      }
      return makeFolder(call.ownerId, folderId, name);
    },

    /** A new file; a name taken in the folder gets a number. */
    async uploadFile(call: ProviderCall, parentId: string | null, file: File) {
      const folderId = await folder(call, parentId);
      const name = await freeName(call.ownerId, folderId, file.name);
      const contentType = file.type || 'application/octet-stream';
      const id = await send(call.ownerId, file, contentType, {
        method: 'POST',
        metadata: { name, mimeType: contentType, parents: [folderRef(folderId)] },
      });
      return drive.find(call.ownerId, id);
    },

    /** A new version of a file's bytes; its type is kept. */
    async replaceContent(ownerId: string, file: GoogleFile, content: File) {
      await send(ownerId, content, file.mimeType, { method: 'PATCH', fileId: file.id });
    },

    async trash(call: ProviderCall, itemId: string) {
      await live(call, itemId);
      await patch(call.ownerId, itemId, { trashed: true });
    },

    /** Takes an entry of the trash back: its folder must be out; a name taken is numbered. */
    async restore(call: ProviderCall, itemId: string): Promise<GoogleFile> {
      const { ownerId } = call;
      const file = await item(call, itemId);
      if (!file.explicitlyTrashed) {
        throw new HTTPException(409, { message: `“${file.name}” isn't an entry of the trash.` });
      }
      const folderId = parentIdOf(file, await drive.rootId(ownerId));
      if (folderId !== null && (await drive.find(ownerId, folderId)).trashed) {
        throw new HTTPException(409, {
          message: 'Its folder is in the trash: restore the folder first.',
        });
      }
      const name = await freeName(ownerId, folderId, file.name, {
        isDirectory: isFolder(file),
        except: itemId,
      });
      return patch(ownerId, itemId, { trashed: false, ...(name !== file.name && { name }) });
    },

    async copy(call: ProviderCall, itemId: string, parentId: string | null): Promise<string> {
      const file = await live(call, itemId);
      const folderId = await folder(call, parentId);
      if (folderId !== null && (await isWithin(call.ownerId, itemId, folderId))) {
        throw new HTTPException(400, { message: 'A folder is not copied into itself.' });
      }
      return copyInto(call.ownerId, file, folderId);
    },

    async delete(call: ProviderCall, itemId: string) {
      await reach(call, itemId);
      await remove(call.ownerId, itemId);
    },

    /** Deletes an empty folder; `undefined` when it still holds something. */
    async dropIfEmpty(call: ProviderCall, folderId: string): Promise<GoogleFile | undefined> {
      const found = await item(call, folderId);
      const held = await drive.childrenOf(call.ownerId, [folderId]);
      if (!isFolder(found) || held.get(folderId)?.length !== 0) return undefined;
      await remove(call.ownerId, folderId);
      return found;
    },
  };
}

export type GoogleDriveService = ReturnType<typeof createGoogleDriveService>;
