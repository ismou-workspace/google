import type {
  CoreChangesClient,
  ProviderCall,
  ToolContext,
  TypeProvider,
} from '@ismou-workspace/app-server';
import type { ReportedEntityChange, ToolResult } from '@ismou-workspace/contracts';
import {
  DRIVE_ITEM_TYPE_ID,
  DriveCopyToolSchema,
  DriveCreateFolderToolSchema,
  DriveGatherToolSchema,
  DrivePlaceToolSchema,
  DriveRenameToolSchema,
} from '@ismou-workspace/drive-contracts';
import { HTTPException } from 'hono/http-exception';
import type { GoogleFile } from './google-drive.mapper';
import type { GoogleDriveService, Move } from './google-drive.service';

export interface GoogleDriveToolsOptions {
  service: GoogleDriveService;
  /** What a tool changes beyond the entity it answers. */
  changes: Pick<CoreChangesClient, 'entity'>;
}

/** The target of a tool of `target: "entity"`: the platform checked there is one. */
const targetOf = ({ entityId }: ToolContext) => entityId as string;

/** The tools of `drive.item` at Google: each answers what takes it back. */
export function createGoogleDriveTools({
  service,
  changes,
}: GoogleDriveToolsOptions): NonNullable<TypeProvider['tools']> {
  const report = (
    ownerId: string,
    id: string,
    change: ReportedEntityChange,
    parentId?: string | null,
  ) => void changes.entity({ type: DRIVE_ITEM_TYPE_ID, ownerId, id, change, parentId });

  /** Who shares the place an item left hears of it, and who shares where it now is. */
  const reportMoved = (ownerId: string, moved: readonly Move[]) => {
    for (const { item, from, to } of moved) {
      report(ownerId, item, 'updated', to);
      if (from !== to) report(ownerId, item, 'updated', from);
    }
  };

  /** Moves one by one: when one fails, those done are put back and the error answered. */
  async function moveAll(
    call: ProviderCall,
    placements: readonly { item: string; folder: string | null }[],
  ): Promise<Move[]> {
    const moved: Move[] = [];
    try {
      for (const { item, folder } of placements) {
        moved.push((await service.update(call, item, { parentId: folder })).move);
      }
    } catch (error) {
      for (const { item, from } of moved.toReversed()) {
        await service.update(call, item, { parentId: from }).catch(() => undefined);
      }
      throw error;
    }
    return moved;
  }

  const back = (moved: readonly Move[]) =>
    moved.toReversed().map(({ item, from }) => ({ item, folder: from }));

  const made = async (ownerId: string, file: GoogleFile): Promise<ToolResult> => ({
    entity: await service.entity(ownerId, file),
    undo: { tool: 'trash', entity: file.id, input: {} },
  });

  return {
    async create_folder(call, { parentId, input }) {
      const { name } = DriveCreateFolderToolSchema.parse(input);
      return made(call.ownerId, await service.createFolder(call, parentId ?? null, name, 'fail'));
    },

    async gather(call, { parentId, input }) {
      const { name, items } = DriveGatherToolSchema.parse(input);
      const folder = await service.createFolder(call, parentId ?? null, name, 'fail');
      let moved: Move[];
      try {
        moved = await moveAll(
          call,
          items.map((item) => ({ item, folder: folder.id })),
        );
      } catch (error) {
        await service.delete(call, folder.id).catch(() => undefined);
        throw error;
      }
      reportMoved(call.ownerId, moved);
      return {
        entity: await service.entity(call.ownerId, await service.item(call, folder.id)),
        undo: { tool: 'place', input: { placements: back(moved), drop_folder: folder.id } },
      };
    },

    async place(call, { input }) {
      const { placements, drop_folder: drop } = DrivePlaceToolSchema.parse(input);
      const moved = await moveAll(call, placements);
      const dropped = drop === undefined ? undefined : await service.dropIfEmpty(call, drop);
      reportMoved(call.ownerId, moved);
      if (dropped) report(call.ownerId, dropped.id, 'deleted', dropped.parents?.[0] ?? null);
      // Taking back a move out of a folder gone since would have nowhere to go.
      if (dropped && moved.some(({ from }) => from === dropped.id)) return {};
      return { undo: { tool: 'place', input: { placements: back(moved) } } };
    },

    async rename(call, tool) {
      const id = targetOf(tool);
      const { name } = DriveRenameToolSchema.parse(tool.input);
      const before = (await service.live(call, id)).name;
      const { file } = await service.update(call, id, { name });
      return {
        entity: await service.entity(call.ownerId, file),
        undo: { tool: 'rename', entity: id, input: { name: before } },
      };
    },

    async copy(call, tool) {
      const { folder } = DriveCopyToolSchema.parse(tool.input);
      const copy = await service.copy(call, targetOf(tool), folder);
      return made(call.ownerId, await service.item(call, copy));
    },

    async upload(call, { parentId, files }) {
      const saved: GoogleFile[] = [];
      try {
        for (const file of files) {
          saved.push(await service.uploadFile(call, parentId ?? null, file));
        }
      } catch (error) {
        // All or nothing.
        for (const { id } of saved) await service.delete(call, id).catch(() => undefined);
        throw error;
      }
      const [first, ...others] = saved as [GoogleFile, ...GoogleFile[]];
      if (others.length === 0) return made(call.ownerId, first);
      for (const file of others) {
        report(call.ownerId, file.id, 'created', parentId ?? null);
      }
      return { entity: await service.entity(call.ownerId, first) };
    },

    async trash(call, tool) {
      const id = targetOf(tool);
      await service.trash(call, id);
      return { undo: { tool: 'restore', entity: id, input: {} } };
    },

    async restore(call, tool) {
      return made(call.ownerId, await service.restore(call, targetOf(tool)));
    },

    async delete(call, tool) {
      const id = targetOf(tool);
      // "Of the trash": a live file is trashed first.
      if (!(await service.item(call, id)).trashed) {
        throw new HTTPException(409, {
          message: 'This item is not in the trash: move it there first.',
        });
      }
      await service.delete(call, id);
      return {};
    },
  };
}
