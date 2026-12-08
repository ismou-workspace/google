import type { GoogleApiGateway } from '../connections/google-api.gateway';
import { FILE_FIELDS, FOLDER_TYPE, type GoogleFile, quoted } from './google-drive.mapper';

export const DRIVE_API = 'https://www.googleapis.com/drive/v3';
export const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
/** The most files Google gives per page. */
const PAGE_SIZE = 1000;
/** How long the id of an account's My Drive is remembered (it may link another Google account). */
const ROOT_TTL_MS = 10 * 60 * 1000;
/** Deeper than any real tree: a walk up stops there (a cycle, a folder of another drive). */
const MAX_DEPTH = 100;
/** Folders asked about in one query (Google limits a query's length). */
const FOLDERS_PER_QUERY = 40;

export interface GoogleDriveGatewayOptions {
  google: Pick<GoogleApiGateway, 'request' | 'requestLinked'>;
}

/** A file at Google, in a URL. */
export const fileUrl = (fileId: string, query: Record<string, string> = {}) =>
  `${DRIVE_API}/files/${encodeURIComponent(fileId)}?${new URLSearchParams(query)}`;

/** The folder a query names: the top of My Drive is Google's `root`. */
export const folderRef = (folderId: string | null) => folderId ?? 'root';

/**
 * The account's Google Drive: its files by query, one by id, the folders above one, and the id
 * of its My Drive (what Google calls `root`).
 */
export function createGoogleDriveGateway({ google }: GoogleDriveGatewayOptions) {
  const roots = new Map<string, { id: Promise<string>; expiresAt: number }>();

  async function find(ownerId: string, fileId: string): Promise<GoogleFile> {
    return google.requestLinked<GoogleFile>(ownerId, fileUrl(fileId, { fields: FILE_FIELDS }));
  }

  /** The id of the account's My Drive (the parent of its top items). */
  function rootId(ownerId: string): Promise<string> {
    const cached = roots.get(ownerId);
    if (cached && cached.expiresAt > Date.now()) return cached.id;
    const id = google
      .requestLinked<{ id: string }>(ownerId, fileUrl('root', { fields: 'id' }))
      .then((root) => root.id);
    id.catch(() => roots.delete(ownerId));
    roots.set(ownerId, { id, expiresAt: Date.now() + ROOT_TTL_MS });
    return id;
  }

  return {
    find,

    rootId,

    /**
     * The files matching a Drive query, at most `limit`; `undefined` when the account linked no
     * Google account.
     */
    async search(
      ownerId: string,
      q: string,
      { limit = Number.POSITIVE_INFINITY }: { limit?: number } = {},
    ): Promise<GoogleFile[] | undefined> {
      const files: GoogleFile[] = [];
      let pageToken: string | undefined;
      do {
        const query = new URLSearchParams({
          q,
          fields: `nextPageToken,files(${FILE_FIELDS})`,
          pageSize: String(Math.min(PAGE_SIZE, limit)),
          orderBy: 'folder,name_natural',
          ...(pageToken && { pageToken }),
        });
        const page = await google.request<{ files?: GoogleFile[]; nextPageToken?: string }>(
          ownerId,
          `${DRIVE_API}/files?${query}`,
        );
        if (!page) return undefined;
        files.push(...(page.body.files ?? []));
        pageToken = page.body.nextPageToken;
      } while (pageToken && files.length < limit);
      return files.slice(0, limit);
    },

    /** The live items of a folder (`null`: the top of My Drive) whose name may be `name`'s. */
    async namesLike(ownerId: string, folderId: string | null, name: string): Promise<GoogleFile[]> {
      // Google matches names by their words' beginnings: the stem finds "name (2).ext" too.
      const stem = name.replace(/\.[^.]*$/, '') || name;
      const q = `${quoted(folderRef(folderId))} in parents and trashed = false and name contains ${quoted(stem)}`;
      const query = new URLSearchParams({
        q,
        fields: 'nextPageToken,files(id,name,mimeType)',
        pageSize: String(PAGE_SIZE),
      });
      const page = await google.requestLinked<{ files?: GoogleFile[] }>(
        ownerId,
        `${DRIVE_API}/files?${query}`,
      );
      return page.files ?? [];
    },

    /** The folders above a file, from its parent up to the top of its drive (left out). */
    async ancestorsOf(ownerId: string, file: GoogleFile, rootId: string): Promise<GoogleFile[]> {
      const ancestors: GoogleFile[] = [];
      let parentId = file.parents?.[0];
      while (parentId !== undefined && parentId !== rootId && ancestors.length < MAX_DEPTH) {
        const parent = await find(ownerId, parentId);
        ancestors.push(parent);
        parentId = parent.parents?.[0];
      }
      return ancestors;
    },

    /**
     * The ids of the folders above a file, nearest first, up to the top of its drive (left out),
     * at most `limit`: Google tells parents one file at a time, so one light read a folder. A
     * folder that can't be read (another drive's, shared from above) ends the chain there.
     */
    async parentIds(ownerId: string, fileId: string, limit: number): Promise<string[]> {
      const parentOf = async (id: string) =>
        (
          await google.requestLinked<Pick<GoogleFile, 'parents'>>(
            ownerId,
            fileUrl(id, { fields: 'parents' }),
          )
        ).parents?.[0];
      const [root, first] = await Promise.all([rootId(ownerId), parentOf(fileId)]);
      const chain: string[] = [];
      let parentId = first;
      while (parentId !== undefined && parentId !== root && chain.length < limit) {
        chain.push(parentId);
        if (chain.length === limit) break;
        parentId = await parentOf(parentId).catch(() => undefined);
      }
      return chain;
    },

    /** Which of these folders hold at least one folder outside the trash. */
    async foldersHolding(ownerId: string, folderIds: readonly string[]): Promise<Set<string>> {
      const holding = new Set<string>();
      for (let start = 0; start < folderIds.length; start += FOLDERS_PER_QUERY) {
        const chunk = folderIds.slice(start, start + FOLDERS_PER_QUERY);
        const parents = chunk.map((id) => `${quoted(id)} in parents`).join(' or ');
        let pageToken: string | undefined;
        do {
          const query = new URLSearchParams({
            q: `mimeType = ${quoted(FOLDER_TYPE)} and trashed = false and (${parents})`,
            fields: 'nextPageToken,files(parents)',
            pageSize: String(PAGE_SIZE),
            ...(pageToken && { pageToken }),
          });
          const page = await google.request<{ files?: GoogleFile[]; nextPageToken?: string }>(
            ownerId,
            `${DRIVE_API}/files?${query}`,
          );
          if (!page) return holding;
          for (const { parents: of = [] } of page.body.files ?? []) {
            for (const id of of) if (chunk.includes(id)) holding.add(id);
          }
          pageToken = page.body.nextPageToken;
        } while (pageToken && !chunk.every((id) => holding.has(id)));
      }
      return holding;
    },
  };
}

export type GoogleDriveGateway = ReturnType<typeof createGoogleDriveGateway>;
