import type { GoogleFile } from '../../src/modules/drive/google-drive.mapper';

/** A file of the fake Google Drive: its bytes (as text), and whether Google drew it. */
export type FakeDriveFile = GoogleFile & { content?: string };

/** The id of Ada's My Drive (Google's `root`). */
export const FAKE_DRIVE_ROOT = 'root-ada';

const json = (body: unknown, status = 200) => Response.json(body, { status });
const notFound = () => json({ error: { code: 404, message: 'File not found.' } }, 404);

type Matcher = (file: FakeDriveFile) => boolean;

/**
 * Drive's query language (`q`), as far as the bridge speaks it: `'id' in parents`,
 * `trashed = true|false`, `mimeType =|!=|contains '...'`, `name|fullText contains '...'`,
 * `modifiedTime < '...'`, `and`, `or`, parentheses.
 */
export function parseDriveQuery(q: string): Matcher {
  const tokens = q.match(/'(?:\\.|[^'\\])*'|\(|\)|[^\s()]+/g) ?? [];
  let position = 0;
  const next = () => tokens[position++] ?? '';
  const peek = () => tokens[position] ?? '';
  const literal = (token: string) => token.slice(1, -1).replace(/\\(.)/g, '$1');

  function term(): Matcher {
    if (peek() === '(') {
      next();
      const inner = or();
      next();
      return inner;
    }
    const left = next();
    const operator = next();
    if (operator === 'in' && next() === 'parents') {
      const id = literal(left) === 'root' ? FAKE_DRIVE_ROOT : literal(left);
      return (file) => file.parents?.includes(id) ?? false;
    }
    const right = next();
    if (left === 'trashed') return (file) => (file.trashed ?? false) === (right === 'true');
    if (left === 'mimeType' && operator === '=') return (file) => file.mimeType === literal(right);
    if (left === 'mimeType' && operator === '!=') return (file) => file.mimeType !== literal(right);
    if (left === 'mimeType') return (file) => file.mimeType.includes(literal(right));
    if (left === 'modifiedTime') return (file) => (file.modifiedTime ?? '') < literal(right);
    if ((left === 'name' || left === 'fullText') && operator === 'contains') {
      const needle = literal(right).toLowerCase();
      return (file) =>
        `${file.name} ${left === 'fullText' ? (file.content ?? '') : ''}`
          .toLowerCase()
          .includes(needle);
    }
    throw new Error(`The fake Drive can't read: ${q}`);
  }
  function and(): Matcher {
    let matcher = term();
    while (peek() === 'and') {
      next();
      const [left, right] = [matcher, term()];
      matcher = (file) => left(file) && right(file);
    }
    return matcher;
  }
  function or(): Matcher {
    let matcher = and();
    while (peek() === 'or') {
      next();
      const [left, right] = [matcher, and()];
      matcher = (file) => left(file) || right(file);
    }
    return matcher;
  }
  return or();
}

/** Google Drive's API, in memory: `files` is what the account's Drive holds. */
export function createFakeGoogleDrive(files: FakeDriveFile[]) {
  let created = 0;
  /** Resumable uploads started: their target (a new file's metadata, or a file's id). */
  const uploads = new Map<string, { metadata?: Partial<GoogleFile>; fileId?: string }>();

  const find = (id: string) => files.find((file) => file.id === id);
  const stamp = () => new Date(Date.UTC(2026, 11, 5, 12, created)).toISOString();
  const newId = (prefix: string) => {
    created += 1;
    return `${prefix}${created}`;
  };
  const view = ({ content: _content, ...file }: FakeDriveFile) => file;

  function make(fields: Partial<GoogleFile>, content?: string): FakeDriveFile {
    // Google names My Drive by its id, whatever it was asked by.
    const parents = fields.parents?.map((id) => (id === 'root' ? FAKE_DRIVE_ROOT : id));
    const file: FakeDriveFile = {
      id: newId('new'),
      name: 'Untitled',
      mimeType: 'application/octet-stream',
      parents: [FAKE_DRIVE_ROOT],
      createdTime: stamp(),
      modifiedTime: stamp(),
      trashed: false,
      explicitlyTrashed: false,
      ...fields,
      ...(parents && { parents }),
      ...(content !== undefined && { content, size: String(content.length) }),
    };
    files.push(file);
    return file;
  }

  /** Trashes or restores a file with everything below it. */
  function setTrashed(file: FakeDriveFile, trashed: boolean) {
    file.trashed = trashed;
    for (const child of files.filter(({ parents }) => parents?.includes(file.id))) {
      if (!child.explicitlyTrashed) setTrashed(child, trashed);
    }
  }

  function api(
    method: string,
    segments: string[],
    query: URLSearchParams,
    body: Record<string, unknown>,
  ): Response {
    const [fileId, action] = segments;
    if (fileId === undefined) {
      if (method === 'GET') {
        const q = query.get('q') ?? '';
        const order = query.get('orderBy');
        if (order && q.includes('fullText')) return json({ error: { message: 'No order' } }, 400);
        const found = files.filter(parseDriveQuery(q));
        if (order === 'modifiedTime desc') {
          found.sort((a, b) => (b.modifiedTime ?? '').localeCompare(a.modifiedTime ?? ''));
        }
        if (order === 'quotaBytesUsed desc') {
          found.sort((a, b) => Number(b.size ?? 0) - Number(a.size ?? 0));
        }
        if (order === 'name_natural') found.sort((a, b) => a.name.localeCompare(b.name));
        return json({ files: found.map(view) });
      }
      if (method === 'POST') return json(view(make(body as Partial<GoogleFile>)));
      return notFound();
    }
    if (fileId === 'root' && method === 'GET') return json({ id: FAKE_DRIVE_ROOT });
    const file = find(fileId);
    if (!file) return notFound();
    if (method === 'GET' && action === 'export') {
      return new Response(`${file.name} as ${query.get('mimeType')}`);
    }
    if (method === 'GET' && query.get('alt') === 'media') {
      return new Response(file.content ?? '');
    }
    if (method === 'GET' && query.get('fields') === 'thumbnailLink') {
      return json(
        file.hasThumbnail ? { thumbnailLink: `https://lh3.googleusercontent.com/${file.id}` } : {},
      );
    }
    if (method === 'GET') return json(view(file));
    if (method === 'PATCH') {
      if (typeof body.name === 'string') file.name = body.name;
      if (typeof body.trashed === 'boolean') {
        file.explicitlyTrashed = body.trashed;
        setTrashed(file, body.trashed);
      }
      const removed = query.get('removeParents')?.split(',') ?? [];
      const added = query.get('addParents');
      if (added) {
        const parent = added === 'root' ? FAKE_DRIVE_ROOT : added;
        file.parents = [...(file.parents ?? []).filter((id) => !removed.includes(id)), parent];
      }
      file.modifiedTime = stamp();
      return json(view(file));
    }
    if (method === 'DELETE') {
      files.splice(files.indexOf(file), 1);
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && action === 'copy') {
      const { id: _id, ...rest } = file;
      return json(view(make({ ...rest, ...(body as Partial<GoogleFile>) }, file.content)));
    }
    return notFound();
  }

  function upload(
    method: string,
    segments: string[],
    query: URLSearchParams,
    body: Record<string, unknown>,
    text: string,
  ): Response {
    const session = query.get('upload_id');
    if (session) {
      const target = uploads.get(session);
      if (!target || method !== 'PUT') return notFound();
      uploads.delete(session);
      if (target.fileId) {
        const file = find(target.fileId);
        if (!file) return notFound();
        Object.assign(file, { content: text, size: String(text.length), modifiedTime: stamp() });
        return json({ id: file.id });
      }
      return json({ id: make(target.metadata ?? {}, text).id });
    }
    if (query.get('uploadType') !== 'resumable') return notFound();
    const [fileId] = segments;
    if (fileId !== undefined && !find(fileId)) return notFound();
    const id = newId('upload');
    uploads.set(id, fileId === undefined ? { metadata: body as Partial<GoogleFile> } : { fileId });
    return new Response(null, {
      headers: { location: `https://www.googleapis.com/upload/drive/v3/files?upload_id=${id}` },
    });
  }

  return {
    files,
    /** A request to Google Drive (`/drive/v3/files...`, `/upload/drive/v3/files...`) or none. */
    respond(
      host: string,
      method: string,
      path: string,
      query: URLSearchParams,
      body: Record<string, unknown>,
      text: string,
    ): Response | undefined {
      if (host === 'lh3.googleusercontent.com') {
        return new Response('picture', { headers: { 'content-type': 'image/png' } });
      }
      const segments = path.split('/').filter(Boolean);
      if (path === '/drive/v3/about') {
        const used = files.reduce((total, { size }) => total + Number(size ?? 0), 0);
        return json({ storageQuota: { usageInDrive: String(used) } });
      }
      if (segments.slice(0, 3).join('/') === 'drive/v3/files') {
        return api(method, segments.slice(3), query, body);
      }
      if (segments.slice(0, 4).join('/') === 'upload/drive/v3/files') {
        return upload(method, segments.slice(4), query, body, text);
      }
      return undefined;
    },
  };
}
