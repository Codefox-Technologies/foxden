import { sql } from "drizzle-orm";
import { IMAGE_TYPES } from "@/lib/core/card/thumbs";
import { fileKind, type FileKind } from "@/lib/core/files/kinds";
import type { Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { rows as sqlRows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";

/**
 * Per record, the first image in the cover field, or with no image the first file's type as an icon; no
 * entry when the field is empty. `rows` must be rows listRecords just returned to this viewer: the file
 * ids come from their values and the query is pinned to those records and that field. The thumbnail
 * re-checks access on every request.
 */
export type CoverKind = FileKind;
export interface Cover { fileId: Id; name: string; kind: CoverKind }

export const coverKind = fileKind;

const uuids = (ids: Id[]) => sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`;

export async function coversFor(tx: Tx, defs: ObjectTypeDef, rows: readonly RecordRow[], coverField: string | null | undefined): Promise<Record<Id, Cover>> {
  const field = coverField ? defs.fields.find((f) => f.key === coverField && f.type === "file" && !f.archivedAt) : undefined;
  if (!field || !rows.length) return {};
  const wanted = new Map<Id, Id[]>();
  for (const r of rows) {
    const ids = r.values[field.key];
    if (Array.isArray(ids)) {
      const ok = ids.filter((x): x is Id => typeof x === "string" && isUuid(x));
      if (ok.length) wanted.set(r.id, ok);
    }
  }
  if (!wanted.size) return {};
  const fileIds = [...new Set([...wanted.values()].flat())];
  const recordIds = [...wanted.keys()];
  const found = await sqlRows<{ id: Id; record_id: Id; name: string; content_type: string }>(tx, sql`
    SELECT id, record_id, name, content_type FROM file
    WHERE id = ANY(${uuids(fileIds)}) AND record_id = ANY(${uuids(recordIds)})
      AND field_id = ${field.id} AND workspace_id = ${defs.workspaceId}`);
  const byId = new Map(found.map((f) => [f.id, f]));
  const out: Record<Id, Cover> = {};
  for (const [recordId, ids] of wanted) {
    // The first image wins.
    const files = ids.map((id) => byId.get(id)).filter((f) => f && f.record_id === recordId) as Array<{ id: Id; name: string; content_type: string }>;
    const pick = files.find((f) => IMAGE_TYPES.has(f.content_type)) ?? files[0];
    if (pick) out[recordId] = { fileId: pick.id, name: pick.name, kind: coverKind(pick.content_type, pick.name) };
  }
  return out;
}
