import { sql } from "drizzle-orm";
import { fetchFile } from "@codefox/shared/contracts/files.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import type {
  PampasRecordNoteRequest,
  PampasRecordNoteResponse,
  PampasRecordRefusal,
  PampasRecordRequest,
  PampasRecordResponse,
} from "@codefox/shared/contracts/pampas-sechura.ts";
import { loadSystemPrincipal, systemActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import type { admittedByFeed } from "@/lib/access/feed";
import { attachFile, MAX_FILE_BYTES } from "@/lib/core/card/files";
import { commentOnRecord, COMMENT_MAX } from "@/lib/core/card/comments";
import { loadTypeDefs } from "@/lib/core/defs";
import { isDomainError } from "@/lib/core/errors";
import { fieldType } from "@/lib/core/fields/registry";
import { readNumber } from "@/lib/core/fields/units";
import { createRecord } from "@/lib/core/records/commands";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, withCommandTx, type Tx } from "@/lib/db/tx";
import { addableBoard, admittedPampasActor, formFields } from "./boards";

/**
 * One Pampas response becomes one record.
 * - As the person who connected the board, checked again every time: the day they can't add to it, the
 * form makes no more records (`no_access` or `board_gone`, both final).
 * - Never twice: the (destination, response) pair is locked and looked up before anything is made, and its
 * row is written with the record.
 * - An answer that does not fit an optional field is left out and said so on the record; one a required
 * field needs refuses the response.
 * - Words a stranger typed never mention anyone.
 * - Files come after the record. One that cannot be fetched just now answers `files_pending`, so Pampas
 * asks again and only that file is fetched.
 */
export type RecordOutcome = { ok: true; answer: PampasRecordResponse } | { ok: false; status: 403 | 410 | 422 | 503; error: PampasRecordRefusal["error"] };

export interface RecordDeps {
  /** Pampas, as `fetchFile` reaches it. */
  peer: Peer;
  /** This install's own address, for the record's link. */
  base: string;
  fetchImpl?: typeof fetch;
  admitted?: typeof admittedByFeed;
}

const refuse = (status: 403 | 410 | 422 | 503, error: PampasRecordRefusal["error"]): RecordOutcome => ({ ok: false, status, error });
const lockKey = (r: { destinationId: string; responseId: string }) => `pampas_response:${r.destinationId}:${r.responseId}`;
const lock = (tx: Tx, key: string) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
/** `<@id>` is how an update names a person to notify, so a stranger's words must not hold one. */
const plain = (s: string) => s.replace(/<@/g, "< @");

interface Row { record_id: Id; files: Record<string, "attached" | "skipped"> }
const rowOf = (tx: Tx, ws: Id, r: { destinationId: string; responseId: string }, forUpdate = false) => one<Row>(tx, sql`
  SELECT record_id, files FROM pampas_response_record
  WHERE workspace_id = ${ws} AND destination_id = ${r.destinationId} AND response_id = ${r.responseId} ${forUpdate ? sql`FOR UPDATE` : sql``}`);

/** Undefined when it cannot be that kind of value. */
function shaped(defs: ObjectTypeDef, f: FieldDef, raw: string | number | boolean | string[]): unknown {
  const words = Array.isArray(raw) ? raw : [typeof raw === "boolean" ? (raw ? "Yes" : "No") : String(raw)];
  switch (f.type) {
    case "number": case "rating": return typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? readNumber(raw) : undefined;
    case "checkbox": return typeof raw === "boolean" ? raw : typeof raw === "string" ? /^(yes|true|on|1)$/i.test(raw.trim()) : undefined;
    case "date": return typeof raw === "string" ? raw.slice(0, 10) : undefined;
    case "status": {
      // A stage is named by its key; a form sends the words a person reads.
      const word = words[0]?.trim().toLowerCase();
      return (defs.stages.get(f.id) ?? []).find((s) => !s.archivedAt && (s.label.toLowerCase() === word || s.key === word))?.key;
    }
    case "select": return words[0];
    case "multi_select": case "tags": return words;
    default: return words.join(", ");
  }
}

function sourceNote(r: PampasRecordRequest, left: string[]): string {
  const lines = [`Made from a response to the Pampas form "${plain(r.form.name)}".`, `The response: ${r.responseUrl}`];
  if (left.length) lines.push("", `Not filled in, because the answer did not fit the field: ${left.join(", ")}.`);
  if (r.extras.length) lines.push("", "Other answers:", ...r.extras.map((e) => `${plain(e.label)}: ${plain(e.text)}`));
  const text = lines.join("\n");
  return text.length > COMMENT_MAX ? `${text.slice(0, COMMENT_MAX - 40)}\n(The rest is on the response.)` : text;
}

type Made = { row: Row; state: "created" | "exists" } | { refusal: RecordOutcome };

async function makeOnce(tx: Tx, actor: Actor, r: PampasRecordRequest): Promise<Made> {
  const ws = actor.principal.workspaceId;
  await lock(tx, lockKey(r));
  const scope = await loadAccessScope(tx, actor);
  const board = addableBoard(scope, r.boardId);
  const before = await rowOf(tx, ws, r);
  // A response that already has its record keeps it, whatever the board is now; its files may still be owed.
  if (before) return { row: before, state: "exists" };
  if (!board) return { refusal: refuse(410, "board_gone") };

  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const { fields } = formFields(scope, defs);
  const values: Record<string, unknown> = {};
  const left: string[] = [];
  for (const [key, raw] of Object.entries(r.values)) {
    const offered = fields.find((x) => x.key === key && x.type !== "file");
    const f = offered && defs.fields.find((x) => x.key === key);
    // A field since deleted, hidden or turned into another kind: the answer stays on the response.
    if (!f || !offered) { left.push(key); continue; }
    const value = shaped(defs, f, raw);
    const fits = value !== undefined && fieldType(f.type).parse(value, f, { stages: defs.stages.get(f.id) ?? [] }).ok;
    if (fits) values[key] = value;
    else if (offered.required) return { refusal: refuse(422, "required") };
    else left.push(f.name);
  }
  const ctx = { tx, actor, cause: "command" as const, causeRef: `pampas:${r.destinationId}:${r.responseId}` };
  const rec = await createRecord(ctx, { board: board.id, title: r.title, values });
  await commentOnRecord(ctx, { recordId: rec.id, body: sourceNote(r, left), visibility: "internal" });
  await tx.execute(sql`
    INSERT INTO pampas_response_record (workspace_id, destination_id, response_id, record_id, form_id)
    VALUES (${ws}, ${r.destinationId}, ${r.responseId}, ${rec.id}, ${r.form.id})`);
  return { row: { record_id: rec.id, files: {} }, state: "created" };
}

function refusalOf(e: unknown): RecordOutcome | null {
  if (!isDomainError(e)) return null;
  if (e.code === "required_field") return refuse(422, "required");
  if (e.code === "not_found" || e.code === "forbidden") return refuse(410, "board_gone");
  return refuse(422, "invalid");
}

/** Answers how many were left out for good, and whether any is still owed. */
async function bringFiles(actor: Actor, r: PampasRecordRequest, row: Row, deps: RecordDeps): Promise<{ skipped: number; pending: boolean }> {
  const ws = actor.principal.workspaceId;
  let pending = false;
  const settle = (tx: Tx, objectId: string, how: "attached" | "skipped") => tx.execute(sql`
    UPDATE pampas_response_record SET files = files || ${JSON.stringify({ [objectId]: how })}::jsonb
    WHERE workspace_id = ${ws} AND destination_id = ${r.destinationId} AND response_id = ${r.responseId}`);
  for (const { fieldKey, ref } of r.files) {
    if (row.files[ref.objectId]) continue;
    const got = ref.app !== "pampas" || ref.bytes > MAX_FILE_BYTES
      ? ({ ok: false, code: "too_large" } as const)
      : await fetchFile({ ref, app: "sechura", secret: deps.peer.secret, origin: deps.peer.origin, fetchImpl: deps.fetchImpl });
    if (!got.ok && !["too_large", "hash_mismatch", "not_found", "not_exportable", "origin_mismatch", "org_mismatch"].includes(got.code)) { pending = true; continue; }
    await withCommandTx(async (tx) => {
      const now = await rowOf(tx, ws, r, true);
      if (!now || now.files[ref.objectId]) return;
      if (!got.ok) return void (await settle(tx, ref.objectId, "skipped"));
      const upload = { name: ref.filename, contentType: got.contentType, bytes: got.bytes };
      const ctx = { tx, actor, cause: "command" as const, causeRef: `pampas:${r.destinationId}:${r.responseId}` };
      const scope = await loadAccessScope(tx, actor);
      const defs = await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM record_index WHERE id = ${now.record_id}`);
      const field = fieldKey && defs && formFields(scope, await loadTypeDefs(tx, defs.object_type_id)).fields.some((f) => f.key === fieldKey && f.type === "file") ? fieldKey : undefined;
      try {
        // In a savepoint: a refusal must not undo the row lock's work.
        await tx.transaction((sp) => attachFile({ ...ctx, tx: sp }, { recordId: now.record_id, field, upload }));
        await settle(tx, ref.objectId, "attached");
      } catch (e) {
        if (!isDomainError(e)) throw e;
        await settle(tx, ref.objectId, "skipped");
      }
    });
  }
  const after = await withCommandTx((tx) => rowOf(tx, ws, r));
  return { skipped: Object.values(after?.files ?? {}).filter((v) => v === "skipped").length, pending };
}

export async function recordFromResponse(r: PampasRecordRequest, deps: RecordDeps): Promise<RecordOutcome> {
  const actor = await admittedPampasActor(r.viewerEmail, deps.admitted);
  if (!actor) return refuse(403, "no_access");
  let made: Made;
  try {
    made = await withCommandTx((tx) => makeOnce(tx, actor, r));
  } catch (e) {
    const refusal = refusalOf(e);
    if (!refusal) throw e;
    return refusal;
  }
  if ("refusal" in made) return made.refusal;
  const files = await bringFiles(actor, r, made.row, deps);
  if (files.pending) return refuse(503, "files_pending");
  return { ok: true, answer: { state: made.state, recordId: made.row.record_id, url: new URL(`/records/${made.row.record_id}`, deps.base).toString(), filesSkipped: files.skipped } };
}

const NOTE_WORDS = {
  edited: (url: string | null) => `The response this record was made from was edited in Pampas${url ? `: ${url}` : "."}\nNothing here was changed. Read the response and update this record if it should follow.`,
  deleted: () => "The response this record was made from was deleted in Pampas.\nNothing here was changed. If the person asked for their data to be removed, remove it here too: this record, its updates and its files still hold what they sent.",
} as const;

/**
 * The record is the team's work by then, so nothing on it is overwritten or removed: one internal update
 * per delivery, in the workspace's System name (the person who connected the board may have left).
 */
export async function noteOnResponse(n: PampasRecordNoteRequest): Promise<PampasRecordNoteResponse> {
  return withCommandTx(async (tx) => {
    const ws = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
    if (!ws) return { state: "unknown" };
    await lock(tx, lockKey(n));
    const row = await one<{ record_id: Id; notes: string[] }>(tx, sql`
      SELECT record_id, notes FROM pampas_response_record
      WHERE workspace_id = ${ws.id} AND destination_id = ${n.destinationId} AND response_id = ${n.responseId}`);
    if (!row) return { state: "unknown" };
    if (row.notes.includes(n.ref)) return { state: "noted" };
    const actor = systemActor(await loadSystemPrincipal(tx, ws.id));
    const body = n.kind === "edited" ? NOTE_WORDS.edited(n.responseUrl) : NOTE_WORDS.deleted();
    try {
      // In a savepoint: an archived record takes no update, and the deletion is still remembered.
      await tx.transaction((sp) => commentOnRecord({ tx: sp, actor, cause: "command", causeRef: `pampas:${n.destinationId}:${n.responseId}` },
        { recordId: row.record_id, body, visibility: "internal" }));
    } catch (e) {
      if (!isDomainError(e)) throw e;
    }
    await tx.execute(sql`
      UPDATE pampas_response_record
      SET notes = array_append(notes, ${n.ref}), response_deleted_at = ${n.kind === "deleted" ? sql`COALESCE(response_deleted_at, now())` : sql`response_deleted_at`}
      WHERE workspace_id = ${ws.id} AND destination_id = ${n.destinationId} AND response_id = ${n.responseId}`);
    return { state: "noted" };
  });
}
