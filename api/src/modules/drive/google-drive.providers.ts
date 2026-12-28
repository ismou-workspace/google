import type {
  CoreChangesClient,
  ProviderCall,
  ProviderInput,
  Providers,
} from '@ismou-workspace/app-server';
import { CHANGE_LIMITS, MAX_STORED_FILE_BYTES } from '@ismou-workspace/contracts';
import {
  DRIVE_FILE_PART,
  DRIVE_ITEM_OPERATIONS,
  DRIVE_ITEM_TYPE_ID,
  type DriveItemAncestors,
  type DriveItemCopyResult,
  DriveItemCopySchema,
  DriveItemUpdateSchema,
  type DriveReplaceResult,
  FolderCreationSchema,
} from '@ismou-workspace/drive-contracts';
import { uploadTooLarge } from '@ismou-workspace/server-kit';
import { HTTPException } from 'hono/http-exception';
import {
  type GoogleApiGateway,
  isMissingScope,
  transferSignal,
} from '../connections/google-api.gateway';
import { done, operationBody, parseInput, requireMethod } from '../providing/provider-input';
import { DRIVE_API, fileUrl, type GoogleDriveGateway } from './google-drive.gateway';
import { createGoogleDriveLists } from './google-drive.lists';
import { downloadNameOf, exportOf, isFolder, isGoogleDocument } from './google-drive.mapper';
import { createGoogleDriveService } from './google-drive.service';
import { createGoogleDriveTools } from './google-drive-tools';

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
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'audio/flac',
  'application/pdf',
];

const MULTIPART = 'multipart/form-data';

export interface GoogleDriveProvidersOptions {
  google: Pick<GoogleApiGateway, 'request' | 'requestLinked' | 'respondLinked'>;
  drive: GoogleDriveGateway;
  changes: Pick<CoreChangesClient, 'entity'>;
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

/**
 * The owner's Google Drive (My Drive), provided as `drive.item`: read and changed at Google,
 * never copied. Folders are Google's; Google's own documents (Docs, Sheets, Slides, Drawings)
 * read as the Office file (or the picture) they export to, and can't take a new version from
 * here. Google keeps no version the bridge can give back: `versions` is left out. An account
 * without a linked Google account, or whose link lacks Drive, has no drive.
 */
export function createGoogleDriveProviders({
  google,
  drive,
  changes,
}: GoogleDriveProvidersOptions): Providers {
  const service = createGoogleDriveService({ google, drive });
  const list = createGoogleDriveLists({ drive, service });

  async function create(call: ProviderCall, parentId: string | null, input: ProviderInput) {
    if (input.contentType?.startsWith(MULTIPART)) {
      const file = fileOf(await input.formData());
      return service.entity(call.ownerId, await service.uploadFile(call, parentId, file));
    }
    const { name, ifExists } = await parseInput(FolderCreationSchema, input);
    return service.entity(call.ownerId, await service.createFolder(call, parentId, name, ifExists));
  }

  /** The file's bytes, the part asked for when Google can give it. */
  async function content(call: ProviderCall, itemId: string, request: Request) {
    requireMethod(request, 'GET');
    const file = await service.item(call, itemId);
    if (isFolder(file)) throw new HTTPException(400, { message: 'A folder has no content.' });
    const exported = exportOf(file);
    if (!exported && isGoogleDocument(file)) {
      throw new HTTPException(415, {
        message: `“${file.name}” only opens at Google: it has no file to download.`,
      });
    }
    const range = exported ? null : request.headers.get('range');
    const url = exported
      ? `${DRIVE_API}/files/${encodeURIComponent(itemId)}/export?${new URLSearchParams({ mimeType: exported.contentType })}`
      : fileUrl(itemId, { alt: 'media' });
    const response = await google.respondLinked(call.ownerId, url, {
      headers: { accept: '*/*', ...(range && { range }) },
      signal: transferSignal(),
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
      ...(!exported && { 'Accept-Ranges': 'bytes' }),
    });
    for (const name of ['Content-Length', 'Content-Range']) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers });
  }

  return {
    [DRIVE_ITEM_TYPE_ID]: {
      async list(call, params) {
        try {
          return await list(call, params);
        } catch (error) {
          // A link without Drive: no drive, until linked again.
          if (isMissingScope(error)) return [];
          throw error;
        }
      },

      // Without a linked Google account: a 409, never a 404 (the core would drop its shares).
      read: async (call, itemId) =>
        service.entity(call.ownerId, await drive.find(call.ownerId, itemId)),

      contains: async ({ ownerId }, ancestor, itemId) =>
        ancestor.type === DRIVE_ITEM_TYPE_ID && service.isWithin(ownerId, ancestor.id, itemId),

      // Live updates: the folders a change lies within, one light read a folder.
      ancestors: async ({ ownerId }, itemId) =>
        (await drive.parentIds(ownerId, itemId, CHANGE_LIMITS.ancestors)).map((id) => ({
          type: DRIVE_ITEM_TYPE_ID,
          id,
        })),

      create,
      tools: createGoogleDriveTools({ service, changes }),

      async update(call, itemId, { parentId, input }) {
        const change = input ? await parseInput(DriveItemUpdateSchema, input) : {};
        const { file } = await service.update(call, itemId, {
          name: change.name,
          parentId: change.root ? null : parentId,
        });
        return service.entity(call.ownerId, file);
      },

      delete: (call, itemId) => service.delete(call, itemId),

      operations: {
        [DRIVE_ITEM_OPERATIONS.content]: content,

        [DRIVE_ITEM_OPERATIONS.thumbnail]: async (call, itemId, request) => {
          requireMethod(request, 'GET');
          const { thumbnailLink } = await google.requestLinked<{ thumbnailLink?: string }>(
            call.ownerId,
            fileUrl(itemId, { fields: 'thumbnailLink' }),
          );
          if (!thumbnailLink) throw new HTTPException(404, { message: 'No picture of it.' });
          const picture = await google.respondLinked(call.ownerId, thumbnailLink, {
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
          requireMethod(request, 'GET');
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

        [DRIVE_ITEM_OPERATIONS.trash]: async (call, itemId, request) => {
          requireMethod(request, 'POST');
          await service.trash(call, itemId);
          return done();
        },

        [DRIVE_ITEM_OPERATIONS.restore]: async (call, itemId, request) => {
          requireMethod(request, 'POST');
          await service.restore(call, itemId);
          return done();
        },

        [DRIVE_ITEM_OPERATIONS.replaceContent]: async (call, itemId, request) => {
          requireMethod(request, 'PUT');
          if (!request.headers.get('content-type')?.startsWith(MULTIPART)) {
            throw new HTTPException(415, { message: 'Send the new version as multipart.' });
          }
          const file = await service.live(call, itemId);
          if (isFolder(file)) throw new HTTPException(400, { message: 'A folder has no content.' });
          if (isGoogleDocument(file)) {
            throw new HTTPException(409, {
              message: `“${file.name}” is a Google document: change it at Google.`,
            });
          }
          await service.replaceContent(call.ownerId, file, fileOf(await request.formData()));
          return Response.json({ version: null } satisfies DriveReplaceResult);
        },

        [DRIVE_ITEM_OPERATIONS.copy]: async (call, itemId, request) => {
          const { parentId } = await operationBody(DriveItemCopySchema, request);
          const id = await service.copy(call, itemId, parentId);
          return Response.json({ id } satisfies DriveItemCopyResult, { status: 201 });
        },
      },
    },
  };
}
