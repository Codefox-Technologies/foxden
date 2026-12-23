import { sql } from "drizzle-orm";
import type { OpOf } from "@/lib/changesets/ops";
import { one, rows, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { DomainError } from "../errors";
import type { Id } from "../types";

/**
 * A board stands in at most one folder (`board.folder_id`), with its place in `board.rail_position` (NULL:
 * alphabetical after the placed ones). What a person can't see is never revealed by the arrangement: the
 * rail draws only the boards they can read, and an empty folder is just its name.
 */
export interface Folder { id: Id; key: string; name: string; position: number; archived: boolean }

export async function listFolders(tx: Tx, workspaceId: Id, opts: { includeArchived?: boolean } = {}): Promise<Folder[]> {
  return (await rows<{ id: Id; key: string; name: string; position: number; archived: boolean }>(tx, sql`
    SELECT id, key, name, position, archived_at IS NOT NULL AS archived FROM board_folder
    WHERE workspace_id = ${workspaceId} ${opts.includeArchived ? sql`` : sql`AND archived_at IS NULL`}
    ORDER BY position, lower(name), key`)).map((f) => ({ ...f }));
}

const unknown = (key: string) => new DomainError("validation", `There's no folder "${key}".`, { code: "unknown_reference" });

export async function folderIdOf(tx: Tx, workspaceId: Id, key: string): Promise<Id> {
  const f = await one<{ id: Id }>(tx, sql`SELECT id FROM board_folder WHERE workspace_id = ${workspaceId} AND key = ${key} AND archived_at IS NULL`);
  if (!f) throw unknown(key);
  return f.id;
}

type FolderOp = OpOf<"create_folder"> | OpOf<"update_folder"> | OpOf<"archive_folder"> | OpOf<"restore_folder">;

/** Runs under the config lock. */
export async function applyFolderOp(tx: Tx, workspaceId: Id, op: FolderOp): Promise<void> {
  const cur = await one<{ id: Id; archived: boolean }>(tx, sql`
    SELECT id, archived_at IS NOT NULL AS archived FROM board_folder WHERE workspace_id = ${workspaceId} AND key = ${op.key} FOR UPDATE`);
  switch (op.op) {
    case "create_folder": {
      if (cur) throw new DomainError("validation", `There's a folder "${op.key}" already.`);
      const pos = op.position ?? Number((await one<{ n: string }>(tx, sql`
        SELECT COALESCE(max(position), 0) + 1 AS n FROM board_folder WHERE workspace_id = ${workspaceId}`))!.n);
      await tx.execute(sql`INSERT INTO board_folder (id, workspace_id, key, name, position) VALUES (${newId()}, ${workspaceId}, ${op.key}, ${op.name}, ${pos})`);
      return;
    }
    case "update_folder":
      if (!cur || cur.archived) throw unknown(op.key);
      await tx.execute(sql`UPDATE board_folder SET name = COALESCE(${op.set.name ?? null}, name), position = COALESCE(${op.set.position ?? null}::int, position) WHERE id = ${cur.id}`);
      return;
    case "archive_folder":
    case "restore_folder": {
      if (!cur) throw unknown(op.key);
      const archive = op.op === "archive_folder";
      if (cur.archived === archive) throw new DomainError("validation", `Folder ${op.key} is already ${archive ? "archived" : "active"}.`);
      await tx.execute(sql`UPDATE board_folder SET archived_at = ${archive ? sql`now()` : sql`NULL`} WHERE id = ${cur.id}`);
      return;
    }
  }
}
