import { capabilitiesOf } from "@/lib/access/capabilities";
import { presetAllows } from "@/lib/access/decision";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey } from "@/lib/access/boards";
import type { Tx } from "@/lib/db/tx";
import { notFound } from "../errors";
import { listRecords } from "../query/list";
import { mayPurge } from "../records/purge";

export async function boardTrash(tx: Tx, actor: Actor, key: string, search: string, cursor: string | null) {
  const scope = await loadAccessScope(tx, actor);
  const board = readableBoardByKey(scope, key);
  if (!board || board.archivedAt) throw notFound("board");
  const page = await listRecords(tx, actor, {
    boardIds: [board.id], search, cursor, includeArchived: true,
    filter: { op: "eq", left: { attr: "archived" }, right: true },
    sort: [{ operand: { attr: "updated_at" }, dir: "desc" }],
  });
  const preset = capabilitiesOf(actor).has("records.archive") ? scope.grants.get(board.id)?.preset ?? null : null;
  return {
    items: page.rows.map(({ id, displayId, title, archivedAt }) => ({ id, displayId, title, archivedAt })),
    next: page.nextCursor, canPurge: mayPurge(actor) && presetAllows(preset, "archive", false), canRestore: presetAllows(preset, "restore", false),
  };
}
export type TrashPage = Awaited<ReturnType<typeof boardTrash>>;
