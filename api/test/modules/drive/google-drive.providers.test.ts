import {
  APP_PROTOCOL_PATHS,
  fillPath,
  type ProviderEntity,
  type ProviderEntityList,
  type ToolResult,
} from '@ismou-workspace/contracts';
import { type DriveItem, DriveItemSchema } from '@ismou-workspace/drive-contracts';
import { describe, expect, it } from 'vitest';
import { type FakeDriveFile, FAKE_DRIVE_ROOT as ROOT } from '../../support/fake-google-drive';
import { ADA, createGoogleTestApp, GRACE, providedPath } from '../../support/google-test-app';

const ITEM = 'drive.item';
const items = providedPath(ITEM);
const READ = 'drive.item:read';
const WRITE = 'drive.item:write';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const operation = (entityId: string, name: string) =>
  fillPath(APP_PROTOCOL_PATHS.providedOperation, { type: ITEM, entityId, operation: name });

const drive = (): FakeDriveFile[] => [
  { id: 'work', name: 'Work', mimeType: 'application/vnd.google-apps.folder', parents: [ROOT] },
  {
    id: 'reports',
    name: 'Reports',
    mimeType: 'application/vnd.google-apps.folder',
    parents: ['work'],
  },
  {
    id: 'budget',
    name: 'Budget.pdf',
    mimeType: 'application/pdf',
    parents: ['work'],
    size: '9',
    content: 'pdf bytes',
    hasThumbnail: true,
    createdTime: '2026-01-02T03:04:05.000Z',
    modifiedTime: '2026-02-03T04:05:06.000Z',
  },
  {
    id: 'notes',
    name: 'Notes.md',
    mimeType: 'text/markdown',
    parents: ['reports'],
    content: '# Notes',
  },
  {
    id: 'plan',
    name: 'Plan',
    mimeType: 'application/vnd.google-apps.document',
    parents: [ROOT],
    hasThumbnail: true,
  },
  {
    id: 'old',
    name: 'Old.txt',
    mimeType: 'text/plain',
    parents: [ROOT],
    trashed: true,
    explicitlyTrashed: true,
    modifiedTime: '2026-03-04T05:06:07.000Z',
  },
];

const setup = () => createGoogleTestApp({ google: { files: drive() } });

async function entitiesOf(response: Response) {
  expect(response.status).toBe(200);
  return ((await response.json()) as ProviderEntityList).entities;
}

const summary = ({ id, parentId, data }: ProviderEntity) => ({
  id,
  parentId,
  name: (data as DriveItem).name,
});

const list = (test: ReturnType<typeof setup>, query = '', within?: { type: string; id: string }) =>
  test
    .asCore(`${items}${query}`, { permission: READ, ...(within && { actorId: GRACE, within }) })
    .then(entitiesOf);

describe('Google Drive, provided as drive.item', () => {
  it('lists the top of My Drive as drive items, Google documents as the files they export to', async () => {
    const test = setup();

    const entities = await list(test);

    expect(entities.map(summary)).toEqual([
      { id: 'work', parentId: null, name: 'Work' },
      { id: 'plan', parentId: null, name: 'Plan' },
    ]);
    for (const { data } of entities) expect(DriveItemSchema.parse(data)).toEqual(data);
    expect(entities[0]?.data).toMatchObject({
      kind: 'folder',
      size: null,
      contents: { folders: 1, documents: 1 },
      covers: [{ id: 'budget' }],
    });
    expect(entities[1]?.data).toEqual({
      kind: 'file',
      name: 'Plan',
      contentType: DOCX,
      size: null,
      width: null,
      height: null,
      durationMs: null,
      hasThumbnail: true,
      contents: null,
      covers: [],
      version: null,
      contentChangedAt: null,
      trashedAt: null,
      inTrash: false,
      deletesAt: null,
      createdBy: { accountId: expect.any(String), appId: 'google' },
    });
  });

  it("lists a folder's items, a search, and the entries of the trash", async () => {
    const test = setup();

    const work = await list(test, '?folder=work');
    expect(work.map(summary)).toEqual([
      { id: 'reports', parentId: 'work', name: 'Reports' },
      { id: 'budget', parentId: 'work', name: 'Budget.pdf' },
    ]);
    expect(work[0]?.data).toMatchObject({ contents: { folders: 0, documents: 1 } });
    expect(work[1]).toMatchObject({
      createdAt: '2026-01-02T03:04:05.000Z',
      updatedAt: '2026-02-03T04:05:06.000Z',
      data: { contentType: 'application/pdf', size: 9 },
    });

    expect((await list(test, '?search=note')).map(({ id }) => id)).toEqual(['notes']);
    const trash = await list(test, '?trashed=true');
    expect(trash.map(({ id }) => id)).toEqual(['old']);
    expect(trash[0]?.data).toMatchObject({ trashedAt: '2026-03-04T05:06:07.000Z' });
  });

  it('within a shared folder, lists only it and what lies below it', async () => {
    const test = setup();
    const within = { type: ITEM, id: 'work' };

    expect((await list(test, '', within)).map(({ id }) => id)).toEqual(['work']);
    expect((await list(test, '?folder=reports', within)).map(({ id }) => id)).toEqual(['notes']);
    expect(await list(test, '?folder=plan', within)).toEqual([]);
    // "Plan" matches too, outside the share.
    expect((await list(test, '?search=p', within)).map(({ id }) => id).sort()).toEqual([
      'budget',
      'reports',
    ]);
    expect(await list(test, '?trashed=true', within)).toEqual([]);
    const outside = await test.asCore(providedPath(ITEM, 'plan'), {
      permission: READ,
      actorId: GRACE,
      within,
    });
    expect(outside.status).toBe(404);
  });

  it('gives an account without Google no drive, and refuses to read one of its items', async () => {
    const test = setup();

    const none = await test.asCore(items, { permission: READ, ownerId: GRACE });
    expect(await entitiesOf(none)).toEqual([]);
    const read = await test.asCore(providedPath(ITEM, 'work'), {
      permission: READ,
      ownerId: GRACE,
    });
    expect(read.status).toBe(409);
  });

  it('gives no drive to a link made before the bridge reached Google Drive, and says to link again', async () => {
    const test = setup();
    test.google.withoutDriveScope();

    expect(await list(test)).toEqual([]);
    const read = await test.asCore(providedPath(ITEM, 'work'), { permission: READ });
    expect(read.status).toBe(409);
    expect(await read.text()).toContain('Allow access to Google again');
  });

  it('creates a folder at Google, reuses one of that name when asked, refuses it otherwise', async () => {
    const test = setup();

    const created = await test.asCore(`${items}?parent=work`, {
      permission: WRITE,
      method: 'POST',
      body: { name: 'Invoices' },
    });
    expect(created.status).toBe(201);
    expect(summary((await created.json()) as ProviderEntity)).toMatchObject({
      parentId: 'work',
      name: 'Invoices',
    });
    expect(test.google.data.files.at(-1)).toMatchObject({
      name: 'Invoices',
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['work'],
    });

    const reused = await test.asCore(`${items}?parent=work`, {
      permission: WRITE,
      method: 'POST',
      body: { name: 'reports', ifExists: 'reuse' },
    });
    expect(((await reused.json()) as ProviderEntity).id).toBe('reports');
    const refused = await test.asCore(`${items}?parent=work`, {
      permission: WRITE,
      method: 'POST',
      body: { name: 'Reports' },
    });
    expect(refused.status).toBe(409);
  });

  it('uploads a file to Google, numbering a name already taken', async () => {
    const test = setup();
    const form = new FormData();
    form.set('file', new File(['new bytes'], 'Budget.pdf', { type: 'application/pdf' }));

    const created = await test.asCore(`${items}?parent=work`, {
      permission: WRITE,
      method: 'POST',
      body: form,
    });

    expect(created.status).toBe(201);
    const entity = (await created.json()) as ProviderEntity;
    expect(entity).toMatchObject({
      parentId: 'work',
      data: { name: 'Budget (2).pdf', contentType: 'application/pdf', size: 9 },
    });
    expect(test.google.data.files.find(({ id }) => id === entity.id)?.content).toBe('new bytes');
    const start = test.google.requests.find(({ path }) => path === '/upload/drive/v3/files');
    expect(start).toMatchObject({
      method: 'POST',
      body: { name: 'Budget (2).pdf', mimeType: 'application/pdf', parents: ['work'] },
      headers: { 'x-upload-content-type': 'application/pdf', 'x-upload-content-length': '9' },
    });
  });

  it("answers a file's bytes, and a Google document exported as the file of its kind", async () => {
    const test = setup();

    const pdf = await test.asCore(operation('budget', 'content'), { permission: READ });
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(pdf.headers.get('content-disposition')).toContain('inline; filename="Budget.pdf"');
    expect(await pdf.text()).toBe('pdf bytes');

    const doc = await test.asCore(operation('plan', 'content'), { permission: READ });
    expect(doc.headers.get('content-type')).toBe('application/octet-stream');
    expect(doc.headers.get('content-disposition')).toContain('attachment; filename="Plan.docx"');
    expect(await doc.text()).toBe(`Plan as ${DOCX}`);

    const picture = await test.asCore(operation('budget', 'thumbnail'), { permission: READ });
    expect(picture.headers.get('content-type')).toBe('image/png');
    expect(await picture.text()).toBe('picture');
    const none = await test.asCore(operation('notes', 'thumbnail'), { permission: READ });
    expect(none.status).toBe(404);
  });

  it('answers the folders above an item, stopping at the shared folder within a share', async () => {
    const test = setup();
    const ancestorsOf = async (within?: { type: string; id: string }) => {
      const response = await test.asCore(operation('notes', 'ancestors'), {
        permission: READ,
        ...(within && { actorId: GRACE, within }),
      });
      return ((await response.json()) as { ancestors: { id: string }[] }).ancestors.map(
        ({ id }) => id,
      );
    };

    expect(await ancestorsOf()).toEqual(['work', 'reports']);
    expect(await ancestorsOf({ type: ITEM, id: 'reports' })).toEqual(['reports']);
  });

  it('renames and moves items at Google, refusing a name already there', async () => {
    const test = setup();

    const renamed = await test.asCore(providedPath(ITEM, 'budget'), {
      permission: WRITE,
      method: 'PATCH',
      body: { name: 'Spending.pdf' },
    });
    expect(summary((await renamed.json()) as ProviderEntity).name).toBe('Spending.pdf');

    const clash = await test.asCore(providedPath(ITEM, 'budget'), {
      permission: WRITE,
      method: 'PATCH',
      body: { name: 'reports' },
    });
    expect(clash.status).toBe(409);

    const top = await test.asCore(providedPath(ITEM, 'notes'), {
      permission: WRITE,
      method: 'PATCH',
      body: { root: true },
    });
    expect(summary((await top.json()) as ProviderEntity).parentId).toBeNull();
    const moved = await test.asCore(`${providedPath(ITEM, 'notes')}?parent=work`, {
      permission: WRITE,
      method: 'PATCH',
    });
    expect(summary((await moved.json()) as ProviderEntity).parentId).toBe('work');
    expect(test.google.data.files.find(({ id }) => id === 'notes')?.parents).toEqual(['work']);
  });

  it('trashes and restores items at Google, a name taken meanwhile getting a number', async () => {
    const test = setup();

    const trashed = await test.asCore(operation('budget', 'trash'), {
      permission: WRITE,
      method: 'POST',
    });
    expect(trashed.status).toBe(204);
    expect((await list(test, '?trashed=true')).map(({ id }) => id).sort()).toEqual([
      'budget',
      'old',
    ]);
    const form = new FormData();
    form.set('file', new File(['other'], 'Budget.pdf', { type: 'application/pdf' }));
    await test.asCore(`${items}?parent=work`, { permission: WRITE, method: 'POST', body: form });

    const restored = await test.asCore(operation('budget', 'restore'), {
      permission: WRITE,
      method: 'POST',
    });

    expect(restored.status).toBe(204);
    expect(test.google.data.files.find(({ id }) => id === 'budget')).toMatchObject({
      name: 'Budget (2).pdf',
      trashed: false,
    });
  });

  it('saves a new version of a file at Google, but not of a Google document', async () => {
    const test = setup();
    const form = () => {
      const body = new FormData();
      body.set('file', new File(['# Notes, again'], 'Notes.md'));
      return body;
    };

    const saved = await test.asCore(operation('notes', 'replace-content'), {
      permission: WRITE,
      method: 'PUT',
      body: form(),
    });
    expect(await saved.json()).toEqual({ version: null });
    expect(test.google.data.files.find(({ id }) => id === 'notes')?.content).toBe('# Notes, again');
    expect(
      test.google.requests.find(({ path }) => path === '/upload/drive/v3/files/notes'),
    ).toMatchObject({ method: 'PATCH', headers: { 'x-upload-content-type': 'text/markdown' } });

    const doc = await test.asCore(operation('plan', 'replace-content'), {
      permission: WRITE,
      method: 'PUT',
      body: form(),
    });
    expect(doc.status).toBe(409);
  });

  it('copies a folder with everything live below it, never into itself', async () => {
    const test = setup();

    const copied = await test.asCore(operation('work', 'copy'), {
      permission: WRITE,
      method: 'POST',
      body: { parentId: null },
    });

    expect(copied.status).toBe(201);
    const { id } = (await copied.json()) as { id: string };
    const files = test.google.data.files;
    const copy = files.find((file) => file.id === id);
    expect(copy).toMatchObject({ name: 'Work (2)', parents: [ROOT] });
    const inside = files.filter(({ parents }) => parents?.includes(id));
    expect(inside.map(({ name }) => name).sort()).toEqual(['Budget.pdf', 'Reports']);
    const reports = inside.find(({ name }) => name === 'Reports');
    expect(files.find(({ parents }) => parents?.includes(reports?.id ?? ''))).toMatchObject({
      name: 'Notes.md',
      content: '# Notes',
    });

    const intoItself = await test.asCore(operation('work', 'copy'), {
      permission: WRITE,
      method: 'POST',
      body: { parentId: 'reports' },
    });
    expect(intoItself.status).toBe(400);
  });

  it('reports its writes with the folders they lie within, one light read a folder', async () => {
    const test = setup();

    await test.asCore(providedPath(ITEM, 'notes'), {
      permission: WRITE,
      method: 'PATCH',
      body: { name: 'Minutes.md' },
    });
    await test.asCore(operation('notes', 'trash'), { permission: WRITE, method: 'POST' });

    const above = [
      { type: ITEM, id: 'reports' },
      { type: ITEM, id: 'work' },
    ];
    expect(await test.core.changes()).toEqual([
      {
        kind: 'entity',
        type: ITEM,
        ownerId: ADA,
        id: 'notes',
        change: 'updated',
        ancestors: above,
      },
    ]);
    expect(test.google.requests.some(({ query }) => query.get('fields') === 'parents')).toBe(true);
  });

  it('deletes an item at Google', async () => {
    const test = setup();

    const deleted = await test.asCore(providedPath(ITEM, 'old'), {
      permission: WRITE,
      method: 'DELETE',
    });

    expect(deleted.status).toBe(204);
    expect(test.google.data.files.some(({ id }) => id === 'old')).toBe(false);
  });

  it('lists files by date, size or name, older than asked, of the families asked', async () => {
    const test = setup();
    const ids = async (query: string) => (await list(test, query)).map(({ id }) => id);

    expect(await ids('?files=true')).toEqual(['budget', 'notes', 'plan']);
    expect(await ids('?files=true&sort=name')).toEqual(['budget', 'notes', 'plan']);
    expect(await ids('?files=true&before=2026-02-01T00:00:00Z')).toEqual(['notes', 'plan']);
    expect(await ids('?files=true&families=pdf')).toEqual(['budget']);
    expect(await ids('?files=true&families=document')).toEqual(['notes', 'plan']);
    expect(await ids('?files=true&limit=1')).toEqual(['budget']);
  });

  it('finds names first, then the text of documents', async () => {
    const test = setup();

    const found = await list(test, '?search=notes');

    expect(found.map(({ id }) => id)).toEqual(['notes']);
    expect((await list(test, '?search=pdf')).map(({ id }) => id)).toEqual(['budget']);
  });

  it('gives Google’s range, and no file for a document it cannot export', async () => {
    const test = setup();
    test.google.data.files.push({
      id: 'poll',
      name: 'Poll',
      mimeType: 'application/vnd.google-apps.form',
      parents: [ROOT],
    });

    await test.asCore(operation('budget', 'content'), {
      permission: READ,
      headers: { range: 'bytes=0-2' },
    });
    expect(test.google.requests.at(-1)?.headers.range).toBe('bytes=0-2');
    const none = await test.asCore(operation('poll', 'content'), { permission: READ });
    expect(none.status).toBe(415);
  });

  it('gathers items in a folder, puts them back when one fails, and takes it back', async () => {
    const test = setup();
    const run = async (tool: string, call: object) => {
      const response = await test.asCore(`${items}/tools/${tool}`, {
        permission: WRITE,
        method: 'POST',
        body: call,
      });
      return { status: response.status, body: (await response.json()) as ToolResult };
    };
    const parentsOf = (id: string) =>
      test.google.data.files.find((file) => file.id === id)?.parents;

    const failed = await run('gather', { input: { name: 'All', items: ['budget', 'missing'] } });
    expect(failed.status).toBe(404);
    expect(parentsOf('budget')).toEqual(['work']);
    expect(test.google.data.files.some(({ name }) => name === 'All')).toBe(false);

    const gathered = await run('gather', { input: { name: 'All', items: ['budget', 'notes'] } });
    expect(gathered.status).toBe(200);
    const folder = gathered.body.entity?.id ?? '';
    expect(parentsOf('budget')).toEqual([folder]);

    const { tool, ...undo } = gathered.body.undo as { tool: string };
    expect((await run(tool, undo)).status).toBe(200);
    expect(parentsOf('budget')).toEqual(['work']);
    expect(parentsOf('notes')).toEqual(['reports']);
    expect(test.google.data.files.some(({ id }) => id === folder)).toBe(false);
  });

  it('deletes by tool only what is in the trash', async () => {
    const test = setup();
    const remove = (entity: string) =>
      test.asCore(`${items}/tools/delete`, {
        permission: WRITE,
        method: 'POST',
        body: { entity, input: {} },
      });

    expect((await remove('budget')).status).toBe(409);
    expect((await remove('old')).status).toBe(200);
    expect(test.google.data.files.some(({ id }) => id === 'old')).toBe(false);
  });

  it('keeps a sharee within the shared folder', async () => {
    const test = setup();
    const within = { type: ITEM, id: 'work' };
    const asGrace = (path: string, body: object, method = 'POST') =>
      test.asCore(path, { permission: WRITE, method, actorId: GRACE, within, body });

    const toTop = await asGrace(providedPath(ITEM, 'budget'), { root: true }, 'PATCH');
    const copyOut = await asGrace(operation('budget', 'copy'), { parentId: null });

    expect([toTop.status, copyOut.status]).toEqual([404, 404]);
  });
});
