import "server-only";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { sql } from "drizzle-orm";
import { commentOnRecord, MENTION_RE } from "@/lib/core/card/comments";
import { attachFile, checkUpload, type Upload } from "@/lib/core/card/files";
import type { DecideResult } from "@/lib/core/approvals/approvals";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError } from "@/lib/core/errors";
import { createRecord } from "@/lib/core/records/commands";
import { FORM_FIELD_TYPES, type FormSettings } from "@/lib/core/views/types";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import type { PortalActor } from "../contract";
import { CLIENT_UPLOAD } from "../upload";
import { reproject } from "../projection";
import { authorizeClient, authorizeClientAction, authorizeSight, NOT_FOUND, stillExposed } from "./authorize";

/**
 * Each action is ONE transaction: authorizeClientAction, the ordinary domain command with a grant for
 * exactly that write, then `stillExposed` under the command's row lock.
 * Nothing in the input names an account, a record's board, or a field beyond what the action is about: the
 * account is the session's, a request writes only its bound form's fields, an upload only the exposed file
 * field it names.
 * Every refusal for something the client can't see is the same `not_found`.
 */

export { CLIENT_UPLOAD } from "../upload";

/** Per client principal, per process. */
export const CLIENT_LIMITS = {
  comment: { max: 30, windowMs: 10 * 60_000 },
  upload: { max: 20, windowMs: 10 * 60_000 },
  request: { max: 10, windowMs: 60 * 60_000 },
  approve: { max: 30, windowMs: 10 * 60_000 },
  follow: { max: 60, windowMs: 10 * 60_000 },
  // Opening a record marks its notices read, so this is about page views.
  read: { max: 300, windowMs: 10 * 60_000 },
} as const;

const limited = () => new DomainError("rate_limited", "That's a lot at once. Please wait a few minutes and try again.");
function limit(kind: keyof typeof CLIENT_LIMITS, actor: PortalActor): void {
  if (!rateLimit(`sechura.portal.${kind}`, actor.principalId, CLIENT_LIMITS[kind])) throw limited();
}

/** The portal's caps before the staff ones. */
export function checkClientUpload(u: Upload): void {
  if (!u || !(u.bytes instanceof Uint8Array)) throw new DomainError("validation", "Choose a file to upload.", { field: "upload" });
  if (u.bytes.byteLength > CLIENT_UPLOAD.maxBytes) throw new DomainError("validation", "Files can be up to 10 MB.", { field: "upload" });
  const { name } = checkUpload(u); // Empty, markup, the staff allowlist
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (!CLIENT_UPLOAD.extensions.has(ext)) throw new DomainError("validation", "That file type can't be uploaded here. Send a PDF, an office document, a photo or a text file.", { field: "upload" });
}

function checkFiles(files: Upload[] | undefined): Upload[] {
  const list = (files ?? []).filter((f) => f && f.bytes?.byteLength > 0);
  if (list.length > CLIENT_UPLOAD.maxFiles) throw new DomainError("validation", `Up to ${CLIENT_UPLOAD.maxFiles} files at a time.`, { field: "upload" });
  for (const f of list) checkClientUpload(f);
  return list;
}

const ctxOf = (tx: Tx, actor: import("@/lib/access/actor").Actor) => ({ tx, actor, cause: "command" as const, causeRef: "portal" });

export const CLIENT_COMMENT_MAX = 4000;

/** Client-visible only. Files need the board's `upload` as well. */
export async function portalComment(actor: PortalActor, input: { recordId: Id; body: string; parentId?: Id | null; files?: Upload[] }): Promise<{ commentId: Id }> {
  limit("comment", actor);
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!body) throw new DomainError("validation", "Write something first.", { field: "body" });
  if (body.length > CLIENT_COMMENT_MAX) throw new DomainError("validation", `Comments can be up to ${CLIENT_COMMENT_MAX} characters.`, { field: "body" });
  // A mention is staff vocabulary: never written by a client.
  if (new RegExp(MENTION_RE.source, "i").test(body)) throw new DomainError("validation", "That text can't be posted as it is.", { field: "body" });
  const files = checkFiles(input.files);
  return withCommandTx(async (tx) => {
    const g = await authorizeClientAction(tx, actor, "comment", input.recordId);
    if (files.length) await authorizeClientAction(tx, actor, "upload", input.recordId);
    let parentId: Id | null = null;
    if (input.parentId !== undefined && input.parentId !== null && input.parentId !== "") {
      // Only a thread the account can see in its copy.
      const parent = isUuid(input.parentId) ? await one<{ comment_id: Id }>(tx, sql`
        SELECT pc.comment_id FROM portal_comment pc JOIN portal_generation pg ON pg.board_id = pc.board_id AND pg.live = pc.generation
        WHERE pc.comment_id = ${input.parentId} AND pc.record_id = ${input.recordId} AND pc.client_account_id = ${actor.clientAccountId}
          AND pc.parent_id IS NULL AND pc.deleted_at IS NULL`) : undefined;
      if (!parent) throw NOT_FOUND();
      parentId = parent.comment_id;
    }
    // The command follows only staff repliers, so the portal adds the client, before the command, whose own
    // projection then carries it.
    await tx.execute(sql`INSERT INTO follower (record_id, principal_id, added_by) VALUES (${input.recordId}, ${actor.principalId}, ${actor.principalId}) ON CONFLICT DO NOTHING`);
    const c = await commentOnRecord(ctxOf(tx, g.actor), { recordId: input.recordId, body, visibility: "client", parentId });
    for (const f of files) await attachFile(ctxOf(tx, g.actor), { recordId: input.recordId, commentId: c.id, upload: f });
    await stillExposed(tx, actor, input.recordId, g.boardId);
    return { commentId: c.id };
  });
}

/** By its field id, as the page names it. */
export async function portalUpload(actor: PortalActor, input: { recordId: Id; fieldId: Id; files: Upload[] }): Promise<{ fileIds: Id[] }> {
  limit("upload", actor);
  const files = checkFiles(input.files);
  if (!files.length) throw new DomainError("validation", "Choose a file to upload.", { field: "upload" });
  return withCommandTx(async (tx) => {
    // The client and the record first: a field question about a record the client can't see is the same
    // not_found.
    const boardId = await authorizeSight(tx, actor, input.recordId);
    const field = isUuid(input.fieldId) ? await one<{ key: string }>(tx, sql`
      SELECT f.key FROM board_portal bp JOIN field f ON f.id = ${input.fieldId}
      WHERE bp.board_id = ${boardId} AND f.id = ANY(bp.exposed_field_ids) AND f.type = 'file' AND f.archived_at IS NULL`) : undefined;
    if (!field) throw NOT_FOUND();
    const g = await authorizeClientAction(tx, actor, "upload", input.recordId, { fieldKeys: [field.key] });
    const ids: Id[] = [];
    for (const f of files) ids.push((await attachFile(ctxOf(tx, g.actor), { recordId: input.recordId, field: field.key, upload: f })).id);
    await stillExposed(tx, actor, input.recordId, g.boardId);
    return { fileIds: ids };
  });
}

/** Bound to the generation the page showed. */
export async function portalDecide(actor: PortalActor, input: { approvalId: Id; generation: number; decision: "approve" | "reject"; comment?: string }): Promise<DecideResult> {
  limit("approve", actor);
  if (input.decision !== "approve" && input.decision !== "reject") throw new DomainError("validation", "Approve or reject.");
  if (!Number.isInteger(input.generation) || input.generation < 1) throw NOT_FOUND();
  return withCommandTx(async (tx) => {
    // Only an approval on a record in the account's live copy is looked at any further: another account's is
    // refused by this one read, at a random id's cost.
    const a = isUuid(input.approvalId) && isUuid(actor?.clientAccountId ?? "") && isUuid(actor?.workspaceId ?? "") ? await one<{ record_id: Id }>(tx, sql`
      SELECT a.record_id FROM approval a
      JOIN portal_record pr ON pr.record_id = a.record_id AND pr.client_account_id = ${actor.clientAccountId} AND NOT pr.reference
      JOIN portal_generation g ON g.board_id = pr.board_id AND g.live = pr.generation
      WHERE a.id = ${input.approvalId} AND a.workspace_id = ${actor.workspaceId}`) : undefined;
    if (!a) throw NOT_FOUND();
    await authorizeClientAction(tx, actor, "approve", a.record_id);
    const { decideAsClient } = await import("../contract");
    const comment = typeof input.comment === "string" && input.comment.trim() ? input.comment.trim().slice(0, 4000) : undefined;
    try {
      return await decideAsClient(tx, actor, { approvalId: input.approvalId, generation: input.generation, decision: input.decision, comment });
    } catch (e) {
      // An approval the contact wasn't asked on is answered like a missing one.
      if (e instanceof DomainError && e.code === "not_found") throw NOT_FOUND();
      throw e;
    }
  });
}

/** Among the fields the board shows clients, read from the board, never a body. */
async function requestFields(tx: Tx, boardId: Id): Promise<{ viewId: Id; fieldKeys: string[]; defs: ObjectTypeDef }> {
  const r = await one<{ view_id: Id; definition: { form?: FormSettings }; kind: string; exposed: Id[]; object_type_id: Id }>(tx, sql`
    SELECT v.id AS view_id, v.definition, v.kind, bp.exposed_field_ids AS exposed, b.object_type_id
    FROM board_portal bp JOIN board b ON b.id = bp.board_id JOIN board_view v ON v.id = bp.request_view_id
    WHERE bp.board_id = ${boardId} AND v.archived_at IS NULL AND v.owner_id IS NULL`);
  if (!r || r.kind !== "form" || !r.definition?.form) throw new DomainError("forbidden", "That isn't available on this board.");
  const defs = await loadTypeDefs(tx, r.object_type_id);
  const keys = r.definition.form.fields.filter((k) => {
    const f = defs.fields.find((x) => x.key === k && !x.archivedAt);
    return !!f && (r.exposed ?? []).includes(f.id) && (FORM_FIELD_TYPES as readonly string[]).includes(f.type);
  });
  return { viewId: r.view_id, fieldKeys: keys, defs };
}

/**
 * Only the title and the form's fields, read by name from `values`; the account is the session's. Answers
 * whether the client can see it now (the board's exposure rule decides that).
 */
export async function portalRequest(actor: PortalActor, input: { boardId: Id; title: string; answered?: Id[]; values?: Record<string, unknown> }): Promise<{ recordId: Id; displayId: string; visible: boolean }> {
  limit("request", actor);
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) throw new DomainError("validation", "Give your request a title.", { field: "title" });
  return withCommandTx(async (tx) => {
    const g = await authorizeClientAction(tx, actor, "request", { board: input.boardId });
    const { viewId, fieldKeys, defs } = await requestFields(tx, g.boardId);
    const accepted = new Set(defs.fields.filter((f) => fieldKeys.includes(f.key)).map((f) => f.id));
    if (input.answered?.some((id) => !accepted.has(id)))
      throw new DomainError("validation", "This form has changed. Copy your answers and reload before sending.");
    const given = input.values ?? {};
    const values: Record<string, unknown> = {};
    for (const k of fieldKeys) {
      const v = Object.prototype.hasOwnProperty.call(given, k) ? given[k] : undefined;
      if (v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length)) values[k] = v;
    }
    // A request starts work, it never closes it: a status takes an open or waiting stage only.
    for (const f of defs.fields) {
      if (f.type !== "status" || f.archivedAt) continue;
      const effective = values[f.key] ?? f.defaultValue;
      const stage = (defs.stages.get(f.id) ?? []).find((st) => st.id === effective || st.key === effective);
      if (!(f.key in values) && stage && (stage.category === "done" || stage.category === "cancelled" || stage.archivedAt))
        throw new DomainError("validation", "A request can't start with this board's default status. Please contact the team.");
      if (stage && (stage.category === "done" || stage.category === "cancelled" || stage.archivedAt))
        throw new DomainError("validation", `A request can't start at ${stage.label}.`, { field: f.key });
    }
    const rec = await createRecord({ tx, actor: g.actor, cause: "command", causeRef: `portal:form:${viewId}` }, { board: g.boardId, title, values });
    await tx.execute(sql`INSERT INTO follower (record_id, principal_id, added_by) VALUES (${rec.id}, ${actor.principalId}, ${actor.principalId}) ON CONFLICT DO NOTHING`);
    await reproject(tx, [rec.id], { history: "incremental" });
    const shown = await one(tx, sql`
      SELECT 1 FROM portal_record pr JOIN portal_generation pg ON pg.board_id = pr.board_id AND pg.target = pr.generation
      WHERE pr.record_id = ${rec.id} AND pr.client_account_id = ${actor.clientAccountId}`);
    return { recordId: rec.id, displayId: rec.displayId, visible: !!shown };
  });
}

/**
 * Read only while the record stays in the account's copy, so a follow never outlives the client's sight of
 * the record. No record event.
 */
export async function portalFollow(actor: PortalActor, input: { recordId: Id; follow: boolean }): Promise<void> {
  limit("follow", actor);
  await withCommandTx(async (tx) => {
    // Following needs the board's "follow" action; stopping never does.
    if (input.follow) await authorizeClientAction(tx, actor, "follow", input.recordId);
    else await authorizeSight(tx, actor, input.recordId);
    if (input.follow)
      await tx.execute(sql`INSERT INTO follower (record_id, principal_id, added_by) VALUES (${input.recordId}, ${actor.principalId}, ${actor.principalId}) ON CONFLICT DO NOTHING`);
    else await tx.execute(sql`DELETE FROM follower WHERE record_id = ${input.recordId} AND principal_id = ${actor.principalId}`);
    await reproject(tx, [input.recordId], { history: "incremental" });
  });
}

/**
 * `recordId` left out: everything. Their own notices only, on a record their account sees now. The
 * portal's copy of each comment follows (its `unread` list).
 */
export async function portalMarkRead(actor: PortalActor, input: { recordId?: Id }): Promise<void> {
  limit("read", actor);
  await withCommandTx(async (tx) => {
    if (input.recordId !== undefined) await authorizeSight(tx, actor, input.recordId);
    else await authorizeClient(tx, actor);
    const read = await rows<{ record_id: Id; status: boolean }>(tx, sql`
      UPDATE portal_notice SET read_at = now()
      WHERE principal_id = ${actor.principalId} AND read_at IS NULL ${input.recordId !== undefined ? sql`AND record_id = ${input.recordId}` : sql``}
      RETURNING record_id, event_id IS NOT NULL AS status`);
    const records = [...new Set(read.map((r) => r.record_id))].sort();
    // A status change's notice is read on its history rows, which an incremental pass keeps.
    if (records.length) await reproject(tx, records, { history: "incremental", notices: read.some((r) => r.status) });
  });
}
