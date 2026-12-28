import { describe, expect, it } from 'vitest';
import {
  downloadNameOf,
  driveEntityOf,
  driveItemOf,
  freeNameOf,
  isGoogleDocument,
  parentIdOf,
  quoted,
} from '../../../src/modules/drive/google-drive.mapper';

const DOC = 'application/vnd.google-apps.document';
const FOLDER = 'application/vnd.google-apps.folder';

describe('Google Drive files, as drive items', () => {
  it('reads a Google document as the file it exports to, without bytes of its own', () => {
    const item = driveItemOf({ id: 'd', name: 'Plan', mimeType: DOC, size: '10' }, 'ada');

    expect(item).toMatchObject({
      kind: 'file',
      name: 'Plan',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 10,
    });
    expect(isGoogleDocument({ mimeType: DOC })).toBe(true);
    expect(isGoogleDocument({ mimeType: FOLDER })).toBe(false);
  });

  it('keeps the type of a Google document it cannot export, and a folder has neither', () => {
    const form = driveItemOf(
      { id: 'f', name: 'Poll', mimeType: 'application/vnd.google-apps.form' },
      'ada',
    );
    const folder = driveItemOf(
      { id: 'x', name: 'Docs', mimeType: FOLDER, size: '4', hasThumbnail: true },
      'ada',
      {
        contents: { folders: 1, photos: 0, videos: 0, audio: 0, documents: 0, other: 0 },
        covers: [],
      },
    );

    expect(form.contentType).toBe('application/vnd.google-apps.form');
    expect(form.size).toBeNull();
    expect(folder).toMatchObject({
      kind: 'folder',
      contentType: null,
      size: null,
      hasThumbnail: false,
      contents: expect.objectContaining({ folders: 1 }),
    });
  });

  it('is in the trash only when trashed by itself, since when Google says', () => {
    const base = { id: 'a', name: 'a.txt', mimeType: 'text/plain' };

    expect(driveItemOf({ ...base, trashed: true }, 'ada').trashedAt).toBeNull();
    expect(
      driveItemOf(
        { ...base, trashed: true, explicitlyTrashed: true, trashedTime: '2026-12-01T10:00:00Z' },
        'ada',
      ).trashedAt,
    ).toBe('2026-12-01T10:00:00.000Z');
    expect(
      driveItemOf({ ...base, explicitlyTrashed: true, modifiedTime: '2026-11-01T00:00:00Z' }, 'ada')
        .trashedAt,
    ).toBe('2026-11-01T00:00:00.000Z');
  });

  it('puts the top of My Drive, and a file shared at Google, at the top', () => {
    expect(parentIdOf({ parents: ['root-id'] }, 'root-id')).toBeNull();
    expect(parentIdOf({}, 'root-id')).toBeNull();
    expect(parentIdOf({ parents: ['folder'] }, 'root-id')).toBe('folder');
    expect(
      driveEntityOf(
        {
          id: 'a',
          name: 'a',
          mimeType: 'text/plain',
          parents: ['folder'],
          modifiedTime: '2026-01-02T00:00:00Z',
        },
        { ownerId: 'ada', rootId: 'root-id' },
      ),
    ).toMatchObject({
      id: 'a',
      parentId: 'folder',
      createdAt: '2026-01-02T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
    });
  });
});

describe('what a picture and the trash say', () => {
  const base = { id: 'a', name: 'a.jpg', mimeType: 'image/jpeg' };

  it('turns the pixels upright, and tells how long a video plays', () => {
    expect(
      driveItemOf({ ...base, imageMediaMetadata: { width: 400, height: 300, rotation: 1 } }, 'ada'),
    ).toMatchObject({ width: 300, height: 400, durationMs: null });
    expect(
      driveItemOf(
        {
          id: 'v',
          name: 'v.mp4',
          mimeType: 'video/mp4',
          videoMediaMetadata: { width: 16, height: 9, durationMillis: '1500' },
        },
        'ada',
      ),
    ).toMatchObject({ width: 16, height: 9, durationMs: 1500 });
  });

  it('deletes what is in the trash thirty days after it went', () => {
    expect(
      driveItemOf({ ...base, trashed: true, trashedTime: '2026-01-01T00:00:00Z' }, 'ada'),
    ).toMatchObject({ inTrash: true, deletesAt: '2026-01-31T00:00:00.000Z' });
    expect(driveItemOf(base, 'ada')).toMatchObject({ inTrash: false, deletesAt: null });
  });
});

describe('names and queries', () => {
  it('escapes what a Drive query holds in quotes', () => {
    expect(quoted(`Ada's \\ notes`)).toBe(`'Ada\\'s \\\\ notes'`);
  });

  it('numbers a name already taken, whatever the case and the accents, keeping the extension', () => {
    expect(freeNameOf('Report.pdf', [])).toBe('Report.pdf');
    expect(freeNameOf('Report.pdf', ['report.PDF'])).toBe('Report (2).pdf');
    expect(freeNameOf('Résumé.pdf', ['Resume.pdf', 'resume (2).pdf'])).toBe('Résumé (3).pdf');
    expect(freeNameOf('v1.2', ['v1.2'], true)).toBe('v1.2 (2)');
    expect(freeNameOf('.env', ['.env'])).toBe('.env (2)');
  });

  it('downloads a Google document under the name of its export', () => {
    expect(downloadNameOf({ name: 'Plan', mimeType: DOC })).toBe('Plan.docx');
    expect(downloadNameOf({ name: 'Plan.DOCX', mimeType: DOC })).toBe('Plan.DOCX');
    expect(downloadNameOf({ name: 'Poll', mimeType: 'application/vnd.google-apps.form' })).toBe(
      'Poll',
    );
    expect(downloadNameOf({ name: 'a.txt', mimeType: 'text/plain' })).toBe('a.txt');
  });
});
