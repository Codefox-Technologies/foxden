import { sql } from "drizzle-orm";
import { rows, withCommandTx, writeTogether, type Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import { fieldType, isComputed, isComputedType } from "../fields/registry";
import { normalise } from "../normalise";
import type { RecordChange } from "../records/hooks";
import type { FieldDef, Id, ObjectTypeDef } from "../types";

/**
 * Called from every record command's transaction, so every process that writes records indexes them.
 * Access is not stored: search ANDs the read predicate at query time, and `board_id` is there only to
 * narrow the scan. `npm run search:reindex` repairs drift.
 */

/**
 * Never a calculated field: its value is shown only to readers of all its sources, a check the shared
 * index can't make.
 */
export const textFields = (defs: ObjectTypeDef): FieldDef[] =>
  defs.fields.filter((f) => !f.archivedAt && f.columnName && !isComputed(f) && fieldType(f.type).norm);

/**
 * Adds the forms people run together: "O'Brien" is found by "obrien", "020 7946 0958" by "02079460958",
 * and "+44 20 7946 0958" by "020 7946 0958" (a country's code is one to three digits, so all three are
 * indexed). A hit quotes the text as written.
 */
export function searchText(text: string): string {
  const names = [...text.matchAll(/\p{L}+(?:['’]\p{L}+)+/gu)].map((m) => m[0].replace(/['’]/g, ""));
  const numbers = [...text.matchAll(/\d[\d\s().-]{5,28}\d/g)].map((m) => m[0].replace(/\D/g, ""));
  const home = [...text.matchAll(/(?:\+|\b00)(\d[\d\s().-]{5,28}\d)/g)].flatMap((m) =>
    [1, 2, 3].map((n) => m[1]!.replace(/\D/g, "").slice(n).replace(/^0/, "")).map((n) => `0${n} ${n}`));
  return normalise([text, ...names, ...numbers, ...home].join(" "));
}

interface Slot { recordId: Id; workspaceId: Id; typeId: Id; boardId: Id; fieldId: Id | null; text: string }

async function writeSlots(tx: Tx, slots: Slot[]): Promise<void> {
  if (slots.length > 1_000) for (let i = 0; i < slots.length; i += 1_000) await writeSlots(tx, slots.slice(i, i + 1_000));
  else if (slots.length) await tx.execute(sql`
    INSERT INTO search_doc (record_id, field_id, workspace_id, object_type_id, board_id, body, tsv)
    VALUES ${sql.join(slots.map((s) => sql`(${s.recordId}, ${s.fieldId}::uuid, ${s.workspaceId}, ${s.typeId}, ${s.boardId},
      ${s.text}, sechura_search_vector(${searchText(s.text)}))`), sql`, `)}
    ON CONFLICT (record_id, field_id) DO UPDATE SET body = EXCLUDED.body, tsv = EXCLUDED.tsv, board_id = EXCLUDED.board_id`);
}

export async function syncSearchDoc(tx: Tx, change: RecordChange): Promise<void> {
  const rec = change.record;
  const before = change.before;
  if (before && before.boardId !== rec.boardId) await tx.execute(sql`UPDATE search_doc SET board_id = ${rec.boardId} WHERE record_id = ${rec.id}`);
  const defs = await loadTypeDefs(tx, rec.objectTypeId);
  const slots: Slot[] = [];
  const slot = async (fieldId: Id | null, text: unknown) => {
    if (typeof text === "string" && text.trim()) slots.push({ recordId: rec.id, workspaceId: rec.workspaceId, typeId: defs.id, boardId: rec.boardId, fieldId, text });
    else if (before) await tx.execute(sql`DELETE FROM search_doc WHERE record_id = ${rec.id} AND field_id IS NOT DISTINCT FROM ${fieldId}::uuid`);
  };
  if (!before || before.title !== rec.title) await slot(null, rec.title);
  for (const f of textFields(defs)) if (!before || rec.values[f.key] !== before.values[f.key]) await slot(f.id, rec.values[f.key]);
  await writeTogether(tx, writeSlots, slots);
}

export const REINDEX_BATCH = 500;

/**
 * In id order, in batches, from the full text, never the clamped n_ column. `fields` limits it to those (a
 * conversion); otherwise stale rows are dropped too. `each` runs one batch: in the caller's transaction
 * (under the type's exclusive gate), or by default a fresh one that share-locks its rows, so a concurrent
 * write can't be overwritten with older text. Returns the records visited.
 */
export async function reindexSearchType(
  defs: ObjectTypeDef, opts: { fields?: FieldDef[]; tx?: Tx } = {},
): Promise<number> {
  const fields = opts.fields ?? textFields(defs);
  const full = !opts.fields;
  const each = <T>(fn: (tx: Tx) => Promise<T>) => (opts.tx ? fn(opts.tx) : withCommandTx(fn));
  let after = "00000000-0000-0000-0000-000000000000";
  let total = 0;
  for (;;) {
    const got = await each(async (tx) => {
      const cols = fields.map((f, i) => sql`r.${ident(f.columnName!)}::text AS ${sql.identifier(`c${i}`)}`);
      const batch = await rows<Record<string, string | null> & { id: Id; workspace_id: Id; board_id: Id; title: string }>(tx, sql`
        SELECT r.id, r.workspace_id, r.board_id, r.title${cols.length ? sql`, ${sql.join(cols, sql`, `)}` : sql``}
        FROM ${ident(defs.tableName)} r WHERE r.id > ${after}::uuid ORDER BY r.id LIMIT ${REINDEX_BATCH}
        ${opts.tx ? sql`` : sql`FOR SHARE`}`);
      if (!batch.length) return null;
      const ids = sql`ARRAY[${sql.join(batch.map((r) => sql`${r.id}`), sql`, `)}]::uuid[]`;
      if (full) await tx.execute(sql`DELETE FROM search_doc WHERE record_id = ANY(${ids})`);
      else await tx.execute(sql`DELETE FROM search_doc WHERE record_id = ANY(${ids})
        AND field_id = ANY(ARRAY[${sql.join(fields.map((f) => sql`${f.id}`), sql`, `)}]::uuid[])`);
      const slots: Slot[] = [];
      for (const r of batch) {
        const base = { recordId: r.id, workspaceId: r.workspace_id, typeId: defs.id, boardId: r.board_id };
        if (full && r.title?.trim()) slots.push({ ...base, fieldId: null, text: r.title });
        fields.forEach((f, i) => {
          const v = r[`c${i}`];
          if (v !== null && v !== undefined && v.trim()) slots.push({ ...base, fieldId: f.id, text: v });
        });
      }
      await writeSlots(tx, slots);
      return batch[batch.length - 1]!.id;
    });
    if (got === null) return total;
    after = got;
    total += REINDEX_BATCH;
  }
}

/** At the end of a conversion, in its transaction, under the type's exclusive gate. */
export async function reindexSearchField(tx: Tx, defs: ObjectTypeDef, field: { id: Id; type: FieldDef["type"]; columnName: string | null }): Promise<void> {
  await tx.execute(sql`DELETE FROM search_doc WHERE field_id = ${field.id}`);
  if (!field.columnName || isComputedType(field.type) || !fieldType(field.type).norm) return;
  const f = defs.fields.find((x) => x.id === field.id);
  await reindexSearchType(defs, { tx, fields: [{ ...(f ?? ({} as FieldDef)), id: field.id, type: field.type, columnName: field.columnName }] });
}

export async function reindexSearch(opts: { typeId?: Id } = {}): Promise<Array<{ typeId: Id; records: number }>> {
  const types = await withCommandTx((tx) => rows<{ id: Id }>(tx, sql`
    SELECT ot.id FROM object_type ot
    WHERE ${opts.typeId ? sql`ot.id = ${opts.typeId}::uuid` : sql`TRUE`}
      AND EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = ot.table_name)
    ORDER BY ot.id`));
  const out: Array<{ typeId: Id; records: number }> = [];
  for (const t of types) {
    const defs = await withCommandTx((tx) => loadTypeDefs(tx, t.id));
    out.push({ typeId: t.id, records: await reindexSearchType(defs) });
  }
  return out;
}
