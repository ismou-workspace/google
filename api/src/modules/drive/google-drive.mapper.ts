import type { ProviderEntity } from '@ismou-workspace/contracts';
import {
  type DriveCover,
  type DriveFolderContents,
  type DriveItem,
  driveItemFamily,
} from '@ismou-workspace/drive-contracts';

/** A file or a folder of Google Drive, as its API gives it (`FILE_FIELDS`). */
export interface GoogleFile {
  id: string;
  name: string;
  mimeType: string;
  /** Its folder; none for the top of a drive, or a file shared with the account at Google. */
  parents?: string[];
  /** In bytes, as a string; none for Google's own documents and folders. */
  size?: string;
  createdTime?: string;
  modifiedTime?: string;
  /** In the trash, by itself or with its folder. */
  trashed?: boolean;
  /** Moved to the trash by itself. */
  explicitlyTrashed?: boolean;
  trashedTime?: string;
  hasThumbnail?: boolean;
  /** Where Google Drive shows it. */
  webViewLink?: string;
  imageMediaMetadata?: { width?: number; height?: number; rotation?: number };
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string };
}

/** What the bridge reads of every file. */
export const FILE_FIELDS =
  'id,name,mimeType,parents,size,createdTime,modifiedTime,trashed,explicitlyTrashed,trashedTime,hasThumbnail,webViewLink,imageMediaMetadata(width,height,rotation),videoMediaMetadata(width,height,durationMillis)';

export const FOLDER_TYPE = 'application/vnd.google-apps.folder';

/** How long Google keeps what is in its trash. */
const TRASH_DAYS = 30;

/** Google's own files (Docs, Sheets...) have types of their own, and no bytes. */
const GOOGLE_TYPE_PREFIX = 'application/vnd.google-apps.';

/** What a Google document's content is: the file of its kind it is exported as. */
export interface GoogleExport {
  contentType: string;
  extension: string;
}

/** Google's documents that export to a file of a kind apps handle (or a picture). */
export const EXPORTS: Readonly<Record<string, GoogleExport>> = {
  'application/vnd.google-apps.document': {
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extension: 'docx',
  },
  'application/vnd.google-apps.spreadsheet': {
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extension: 'xlsx',
  },
  'application/vnd.google-apps.presentation': {
    contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    extension: 'pptx',
  },
  'application/vnd.google-apps.drawing': { contentType: 'image/png', extension: 'png' },
};

/** Whether the file is one of Google's own (a Doc, a Sheet, a Form...): it has no bytes. */
export const isGoogleDocument = (file: Pick<GoogleFile, 'mimeType'>) =>
  file.mimeType.startsWith(GOOGLE_TYPE_PREFIX) && file.mimeType !== FOLDER_TYPE;

/** How a Google document is read: `undefined` for a file with bytes, or one Google can't export. */
export const exportOf = (file: Pick<GoogleFile, 'mimeType'>): GoogleExport | undefined =>
  EXPORTS[file.mimeType];

/** Whether the file is a folder. */
export const isFolder = (file: Pick<GoogleFile, 'mimeType'>) => file.mimeType === FOLDER_TYPE;

const contentTypeOf = (file: Pick<GoogleFile, 'mimeType'>) =>
  isFolder(file) ? null : (exportOf(file)?.contentType ?? file.mimeType);

const lookOf = (file: Pick<GoogleFile, 'name' | 'mimeType'>) => ({
  kind: isFolder(file) ? ('folder' as const) : ('file' as const),
  name: file.name,
  contentType: contentTypeOf(file),
});

export const familyOf = (file: Pick<GoogleFile, 'name' | 'mimeType'>) =>
  driveItemFamily(lookOf(file));

/** What lies directly in a folder, and the files its picture shows. */
export interface FolderFacts {
  contents: DriveFolderContents;
  covers: DriveCover[];
}

/** The facts of a folder from its live direct children. */
export function folderFactsOf(children: readonly GoogleFile[]): FolderFacts {
  const contents: DriveFolderContents = {
    folders: 0,
    photos: 0,
    videos: 0,
    audio: 0,
    documents: 0,
    other: 0,
  };
  for (const child of children) {
    const family = familyOf(child);
    if (family === 'folder') contents.folders += 1;
    else if (family === 'photo') contents.photos += 1;
    else if (family === 'video') contents.videos += 1;
    else if (family === 'audio') contents.audio += 1;
    else if (['document', 'spreadsheet', 'presentation', 'pdf'].includes(family)) {
      contents.documents += 1;
    } else contents.other += 1;
  }
  const covers = children
    .filter((child) => !isFolder(child))
    .sort((left, right) => (right.modifiedTime ?? '').localeCompare(left.modifiedTime ?? ''))
    .slice(0, 3)
    .map((child) => ({
      id: child.id,
      name: child.name,
      contentType: contentTypeOf(child),
      hasThumbnail: child.hasThumbnail === true,
    }));
  return { contents, covers };
}

/** A picture's or a video's pixels, turned upright, and how long it plays. */
function mediaOf({ imageMediaMetadata: image, videoMediaMetadata: video }: GoogleFile) {
  const turned = (image?.rotation ?? 0) % 2 === 1;
  const sides = image ?? video;
  const width = (turned ? sides?.height : sides?.width) || null;
  const height = (turned ? sides?.width : sides?.height) || null;
  const duration = video?.durationMillis === undefined ? null : Number(video.durationMillis);
  return { width, height, durationMs: duration };
}

function deletesAt(file: GoogleFile): string | null {
  const since = file.trashedTime ?? file.modifiedTime;
  if (!file.trashed || !since) return null;
  return new Date(Date.parse(since) + TRASH_DAYS * 86_400_000).toISOString();
}

/**
 * A Google file as a `drive.item`. Google's documents read as the file they export to (a Doc as
 * a `.docx`), their name unchanged: their kind comes from that type. Everything at Google
 * belongs to the owner, who made it at Google. `facts`: a folder's, when known.
 */
export function driveItemOf(file: GoogleFile, ownerId: string, facts?: FolderFacts): DriveItem {
  const folder = isFolder(file);
  return {
    ...lookOf(file),
    size: folder || file.size === undefined ? null : Number(file.size),
    ...mediaOf(file),
    hasThumbnail: !folder && file.hasThumbnail === true,
    contents: facts?.contents ?? null,
    covers: facts?.covers ?? [],
    version: null,
    contentChangedAt: null,
    trashedAt: file.explicitlyTrashed
      ? new Date(file.trashedTime ?? file.modifiedTime ?? Date.now()).toISOString()
      : null,
    inTrash: file.trashed === true,
    deletesAt: deletesAt(file),
    createdBy: { accountId: ownerId, appId: 'google' },
  };
}

/** Its folder in the platform's terms: none at the top of My Drive (`rootId`). */
export function parentIdOf(file: Pick<GoogleFile, 'parents'>, rootId: string): string | null {
  const parent = file.parents?.[0];
  return parent === undefined || parent === rootId ? null : parent;
}

export function driveEntityOf(
  file: GoogleFile,
  { ownerId, rootId, facts }: { ownerId: string; rootId: string; facts?: FolderFacts | undefined },
): ProviderEntity {
  const now = new Date().toISOString();
  return {
    id: file.id,
    parentId: parentIdOf(file, rootId),
    url: file.webViewLink ?? null,
    createdAt: file.createdTime ?? file.modifiedTime ?? now,
    updatedAt: file.modifiedTime ?? file.createdTime ?? now,
    data: driveItemOf(file, ownerId, facts),
  };
}

/** A string in a Drive query (`q`): quotes and backslashes escaped. */
export const quoted = (value: string) => `'${value.replace(/[\\']/g, (char) => `\\${char}`)}'`;

/** A name as the drive compares them: whatever the case and the accents. */
export const comparable = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** The name's stem and extension: "report.pdf" → "report", ".pdf" (folders keep their name). */
function splitName(name: string, folder: boolean): [string, string] {
  const dot = name.lastIndexOf('.');
  return folder || dot <= 0 ? [name, ''] : [name.slice(0, dot), name.slice(dot)];
}

/** The name, or the first "name (2).ext" none of `taken` holds. */
export function freeNameOf(name: string, taken: readonly string[], folder = false): string {
  const used = new Set(taken.map(comparable));
  if (!used.has(comparable(name))) return name;
  const [stem, extension] = splitName(name, folder);
  for (let number = 2; ; number += 1) {
    const candidate = `${stem} (${number})${extension}`;
    if (!used.has(comparable(candidate))) return candidate;
  }
}

/** The name a Google document downloads under: with its export's extension. */
export function downloadNameOf(file: Pick<GoogleFile, 'name' | 'mimeType'>): string {
  const exported = exportOf(file);
  if (!exported) return file.name;
  const extension = `.${exported.extension}`;
  return file.name.toLowerCase().endsWith(extension) ? file.name : `${file.name}${extension}`;
}
