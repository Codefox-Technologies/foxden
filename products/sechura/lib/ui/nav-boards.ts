import { sql } from "drizzle-orm";
import type { AccessScope } from "@/lib/access/boards";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { faceOf, type BoardColour, type BoardIcon, type BoardLook } from "./board-look";

/**
 * The access scope's readable, unarchived boards, in the rail's order: placed boards first
 * (`rail_position`), then by name.
 */
export interface NavBoard {
  id: Id; key: string; name: string; private: boolean;
  /** "Job": the icon's source. */
  typeName: string;
  colour: BoardColour; icon: BoardIcon;
  /** Null: both derived. */
  look: BoardLook | null;
  folderId: Id | null;
  position: number | null;
}

export function railOrder<T extends { name: string; position: number | null }>(list: T[]): T[] {
  return [...list].sort((a, b) =>
    a.position !== null && b.position !== null ? a.position - b.position || a.name.localeCompare(b.name, "en-GB")
      : a.position !== null ? -1 : b.position !== null ? 1 : a.name.localeCompare(b.name, "en-GB"));
}

export async function navBoards(tx: Tx, scope: AccessScope): Promise<NavBoard[]> {
  const readable = [...scope.boards.values()].filter((b) => scope.grants.has(b.id) && !b.archivedAt);
  const typeIds = [...new Set(readable.map((b) => b.objectTypeId))];
  const types = typeIds.length ? await rows<{ id: Id; name: string }>(tx, sql`
    SELECT id, name FROM object_type WHERE id = ANY(ARRAY[${sql.join(typeIds.map((t) => sql`${t}`), sql`, `)}]::uuid[])`) : [];
  const typeName = new Map(types.map((t) => [t.id, t.name]));
  return railOrder(readable.map((b) => {
    const tn = typeName.get(b.objectTypeId) ?? "";
    return {
      id: b.id, key: b.key, name: b.name, private: b.visibility === "private", typeName: tn, ...faceOf(b, tn),
      look: b.look ?? null, folderId: b.folderId ?? null, position: b.railPosition ?? null,
    };
  }));
}
