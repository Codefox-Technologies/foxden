import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey } from "@/lib/access/boards";
import { fieldHidden } from "@/lib/access/decision";
import { recordReadPredicate } from "@/lib/access/predicate";
import { ident } from "@/lib/core/ddl/manager";
import { loadTypeDefs } from "@/lib/core/defs";
import { notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { rows, toDate, type Tx } from "@/lib/db/tx";

interface GalleryRow {
  id: Id; record_id: Id; name: string; content_type: string; size_bytes: number; version: number;
  lineage: Id; total: string; field_id: Id | null; comment_id: Id | null; title: string; number: string;
  uploaded_by_name: string | null; created_at: Date;
}

/** Prefers the version the record actually holds after an undo. */
export async function boardFiles(tx: Tx, actor: Actor, key: string, before: Id | null) {
  const scope = await loadAccessScope(tx, actor);
  const board = readableBoardByKey(scope, key);
  if (!board || board.archivedAt) throw notFound("board");
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const fields = defs.fields.filter((f) => f.type === "file" && !fieldHidden(scope, f.id));
  const names = new Map(fields.map((f) => [f.id, f.name]));
  const pageSize = 100;
  const result = await rows<GalleryRow>(tx, sql`
    WITH visible AS (
      SELECT f.*, coalesce(f.version_of, f.id) AS lineage, t.title, t.number, p.name AS uploaded_by_name,
        EXISTS (SELECT 1 FROM record_multi m WHERE m.record_id = f.record_id AND m.field_id = f.field_id AND m.value = f.id) AS held
      FROM file f JOIN ${ident(defs.tableName)} t ON t.id = f.record_id
        JOIN principal p ON p.id = f.uploaded_by
      WHERE t.board_id = ${board.id} AND t.archived_at IS NULL AND ${recordReadPredicate(scope, defs, "t")}
        AND (f.field_id IS NULL OR f.field_id IN (SELECT jsonb_array_elements_text(${JSON.stringify([...names.keys()])}::jsonb)::uuid))
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY lineage ORDER BY held DESC, version DESC) AS position,
        count(*) OVER (PARTITION BY lineage) AS total FROM visible
    ) SELECT * FROM ranked WHERE position = 1 ${before ? sql`AND id < ${before}` : sql``}
    ORDER BY id DESC LIMIT ${pageSize + 1}`);
  const files = result.slice(0, pageSize).map((f) => ({
    id: f.id, name: f.name, contentType: f.content_type, sizeBytes: Number(f.size_bytes), createdAt: toDate(f.created_at)!,
    uploadedByName: f.uploaded_by_name, version: f.version, versionCount: Number(f.total), lineageId: f.lineage,
    record: { id: f.record_id, title: f.title, displayId: `${defs.numberPrefix}-${f.number}` },
    versioned: !f.comment_id, field: f.field_id ?? (f.comment_id ? "comment" : "card"),
    place: f.field_id ? names.get(f.field_id)! : f.comment_id ? "In an update" : "On the card",
  }));
  return { files, before: result.length > pageSize ? files.at(-1)!.id : null };
}
export type BoardFiles = Awaited<ReturnType<typeof boardFiles>>;
