import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { sanitizeFilename } from "@codefox/shared/storage/filename.ts";
import type { Actor } from "@/lib/access/actor";
import { assertCanWrite, fieldHidden, fieldReadOnly } from "@/lib/access/decision";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { logError } from "@/lib/ops/log";
import { objectStore } from "@/lib/storage";
import { DomainError, isDomainError } from "../errors";
import { lockForWrite, updateRecord, type CommandContext } from "../records/commands";
import type { Id } from "../types";
import { reproject } from "@/lib/portal/projection";
import { MAX_FILE_BYTES } from "../files/kinds";
import { readableCard } from "./access";
import { visibilitiesFor, type CommentVisibility } from "./comments";

export { MAX_FILE_BYTES };

/**
 * Must match Pampas' default allowlist (products/pampas/lib/uploads/allowlist.ts): never svg, html or
 * executables.
 */
export const ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set([
  "jpg", "jpeg", "png", "webp", "gif", "heic", "heif",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
  "txt", "md", "csv", "rtf", "zip",
  "mp3", "mp4", "m4a", "mov", "wav", "webm", "json",
]);
// Markup a browser could render as a document: html, svg, xhtml, and any */xml or *+xml type.
const isMarkup = (t: string) => t === "text/html" || t === "image/svg+xml" || t.endsWith("/xml") || t.endsWith("+xml");

export interface Upload { name: string; contentType: string; bytes: Uint8Array }

export function checkUpload(u: Upload): { name: string; contentType: string } {
  const name = sanitizeFilename(u.name);
  if (u.bytes.byteLength === 0) throw new DomainError("validation", "The file is empty.", { field: "upload" });
  if (u.bytes.byteLength > MAX_FILE_BYTES) throw new DomainError("validation", "Files can be up to 25 MB.", { field: "upload" });
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : null;
  // Parameters are dropped before the check and the store.
  const contentType = u.contentType.split(";")[0]!.trim().toLowerCase() || "application/octet-stream";
  if (!ext || !ALLOWED_EXTENSIONS.has(ext) || isMarkup(contentType))
    throw new DomainError("validation", "That file type isn't allowed.", { field: "upload" });
  return { name, contentType };
}

export interface FileView {
  id: Id; recordId: Id; name: string; contentType: string; sizeBytes: number; sha256: string;
  fieldId: Id | null; fieldKey: string | null; uploadedBy: Id; createdAt: Date;
  /** The update it was attached to, if any (an update's files have no versions). */
  commentId: Id | null;
  /** Its number in its lineage (1 for a file never replaced), the lineage's first file, and how many versions it holds. */
  version: number; lineageId: Id; versionCount: number;
  /** The earlier version whose contents a restore copied into this one. */
  restoredFrom: Id | null;
  /** Null when the reader can't be told. */
  uploadedByName: string | null;
  /** A field's file that the field's value holds now (false off a field): what a new version there may replace. */
  held: boolean;
}

/**
 * The bytes are written to the object store first, outside any lock; if the command then fails they are
 * removed. A caller's transaction that rolls back AFTER this returns leaves them orphaned.
 * `replaces` makes the upload a new version of a file already in the same place: in a field it takes the
 * old id's place in the value, so undo puts the old version back. The old version stays, immutable.
 */
export async function attachFile(ctx: CommandContext, input: { recordId: Id; field?: string; commentId?: Id; upload: Upload; replaces?: Id }): Promise<FileView> {
  if (input.field !== undefined && input.commentId !== undefined) throw new DomainError("validation", "A file goes in a field or on a comment, not both.");
  if (input.replaces !== undefined && input.commentId !== undefined) throw new DomainError("validation", "A file on an update has no versions.");
  const { name, contentType } = checkUpload(input.upload);
  return storeVersion(ctx, { recordId: input.recordId, field: input.field, commentId: input.commentId, replaces: input.replaces, name, contentType,
    bytes: Buffer.from(input.upload.bytes) });
}

/**
 * Its contents become a new version at the top of the lineage (a copy: a file row owns its storage key).
 * Needs what uploading a new version there needs.
 */
export async function restoreFileVersion(ctx: CommandContext, input: { fileId: Id }): Promise<FileView> {
  const old = isUuid(input.fileId) ? await one<Record<string, unknown>>(ctx.tx, sql`
    ${FILE_SELECT} WHERE f.id = ${input.fileId} AND f.workspace_id = ${ctx.actor.principal.workspaceId}`) : undefined;
  const missing = () => new DomainError("not_found", "That file doesn't exist or you can't see it.");
  if (!old) throw missing();
  const { scope } = await readableCard(ctx.tx, ctx.actor, old.record_id as Id).catch((e) => {
    throw isDomainError(e) && e.code === "not_found" ? missing() : e;
  });
  if (old.field_id && fieldHidden(scope, old.field_id as Id)) throw missing();
  if (old.comment_id) throw new DomainError("validation", "A file on an update has no versions.");
  const lineage = await lineageOf(ctx.tx, old.record_id as Id, old.field_id as Id | null, (old.version_of as Id | null) ?? (old.id as Id));
  const current = currentOf(lineage);
  if (current.id === old.id) throw new DomainError("validation", `That is already the current version of ${current.name}.`);
  const bytes = await objectStore().get(old.storage_key as string);
  return storeVersion(ctx, {
    recordId: old.record_id as Id, field: (old.field_key as string | null) ?? undefined, replaces: current.id,
    name: old.name as string, contentType: old.content_type as string, bytes, restoredFrom: old.id as Id,
  });
}

async function storeVersion(ctx: CommandContext, input: {
  recordId: Id; field?: string; commentId?: Id; replaces?: Id; restoredFrom?: Id; name: string; contentType: string; bytes: Buffer;
}): Promise<FileView> {
  const { name, contentType, bytes } = input;
  const id = newId();
  const storageKey = `files/${id}`;
  const store = objectStore();
  await store.put(storageKey, bytes);
  try {
    const { scope, defs, rec, view } = await lockForWrite(ctx, input.recordId);
    let field = null as (typeof defs.fields)[number] | null;
    if (input.field !== undefined) {
      // A file field hidden from the uploader is answered like one that doesn't exist; a read-only one is
      // refused.
      field = defs.fields.find((f) => f.key === input.field && !f.archivedAt && !fieldHidden(scope, f.id)) ?? null;
      if (!field) throw new DomainError("validation", `"${input.field}" isn't a field of ${defs.name}.`, { field: input.field });
      if (field.type !== "file") throw new DomainError("validation", `${field.name} doesn't hold files.`, { field: field.key });
      if (fieldReadOnly(scope, field.id)) throw new DomainError("forbidden", `${field.name} is read-only for you.`, { field: field.key, reason: "field_read_only" });
    } else {
      assertCanWrite(scope, "comment", view, view);
    }
    if (rec.row.archivedAt) throw new DomainError("validation", "This record is archived. Restore it first.");
    // Only one of the uploader's own live comments of this record, one they can see. Any other answers like a
    // missing one.
    let commentId: Id | null = null;
    if (input.commentId !== undefined) {
      const c = isUuid(input.commentId) ? await one<{ id: Id; visibility: CommentVisibility }>(ctx.tx, sql`
        SELECT id, visibility FROM comment WHERE id = ${input.commentId} AND record_id = ${rec.row.id}
          AND author_id = ${ctx.actor.principal.id} AND deleted_at IS NULL`) : undefined;
      if (!c || !visibilitiesFor(ctx.actor.principal.kind).includes(c.visibility))
        throw new DomainError("validation", "That comment isn't on this record.", { field: "commentId" });
      commentId = c.id;
    }
    // Only the current version of a lineage in this same place can be replaced.
    const inField = (rec.row.values[field?.key ?? ""] as Id[] | undefined) ?? [];
    let replaced: FileView | null = null;
    let version = 1;
    let versionOf: Id | null = null;
    if (input.replaces !== undefined) {
      const was = isUuid(input.replaces) ? await one<Record<string, unknown>>(ctx.tx, sql`
        ${FILE_SELECT} WHERE f.id = ${input.replaces} AND f.record_id = ${rec.row.id} AND f.comment_id IS NULL
          AND f.field_id IS NOT DISTINCT FROM ${field?.id ?? null}::uuid`) : undefined;
      if (!was) throw new DomainError("validation", field ? `That file isn't in ${field.name}.` : "That file isn't on this card.", { field: "replaces" });
      const lineage = await lineageOf(ctx.tx, rec.row.id, field?.id ?? null, (was.version_of as Id | null) ?? (was.id as Id));
      replaced = currentOf(lineage);
      if (replaced.id !== was.id) throw new DomainError("validation", `That isn't the current version of ${replaced.name}.`, { field: "replaces" });
      if (field && !inField.includes(replaced.id)) throw new DomainError("validation", `${replaced.name} is no longer in ${field.name}.`, { field: "replaces" });
      versionOf = replaced.lineageId;
      version = Math.max(...lineage.map((v) => v.version)) + 1;
    }
    const createdAt = ctx.now ?? new Date();
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await ctx.tx.execute(sql`
      INSERT INTO file (id, workspace_id, record_id, field_id, comment_id, name, content_type, size_bytes, sha256, storage_key, uploaded_by, created_at,
                        version_of, version, restored_from)
      VALUES (${id}, ${rec.row.workspaceId}, ${rec.row.id}, ${field?.id ?? null}, ${commentId}, ${name}, ${contentType}, ${bytes.byteLength},
              ${sha256}, ${storageKey}, ${ctx.actor.principal.id}, ${createdAt.toISOString()}::timestamptz,
              ${versionOf}, ${version}, ${input.restoredFrom ?? null})`);
    if (field) {
      const next = replaced ? inField.map((x) => (x === replaced!.id ? id : x)) : [...inField, id];
      await updateRecord(ctx, { recordId: rec.row.id, set: { [field.key]: next } });
    }
    // A comment's files are part of what clients see, so the portal's copy follows in this transaction.
    if (commentId) await reproject(ctx.tx, [rec.row.id], { history: "incremental" });
    return {
      id, recordId: rec.row.id, name, contentType, sizeBytes: bytes.byteLength, sha256,
      fieldId: field?.id ?? null, fieldKey: field?.key ?? null, uploadedBy: ctx.actor.principal.id, createdAt,
      commentId, version, lineageId: versionOf ?? id, versionCount: version, restoredFrom: input.restoredFrom ?? null,
      uploadedByName: ctx.actor.principal.name, held: !!field,
    };
  } catch (e) {
    // Why the file was refused is what the person hears, whether or not the bytes could be taken back.
    await store.delete(storageKey).catch((x: unknown) => logError(`[files] ${storageKey} was left behind`, x));
    throw e;
  }
}

const FILE_SELECT = sql`
  SELECT f.*, fd.key AS field_key, p.name AS uploader_name,
    (f.field_id IS NOT NULL AND EXISTS (SELECT 1 FROM record_multi m WHERE m.record_id = f.record_id AND m.field_id = f.field_id AND m.value = f.id)) AS in_value
  FROM file f LEFT JOIN field fd ON fd.id = f.field_id LEFT JOIN principal p ON p.id = f.uploaded_by`;

function fileViewFrom(f: Record<string, unknown>): FileView & { inValue: boolean } {
  const inValue = f.in_value === true;
  return {
    id: f.id as Id, recordId: f.record_id as Id, name: f.name as string, contentType: f.content_type as string,
    sizeBytes: Number(f.size_bytes), sha256: f.sha256 as string, fieldId: (f.field_id as Id | null) ?? null,
    fieldKey: (f.field_key as string | null) ?? null, uploadedBy: f.uploaded_by as Id, createdAt: toDate(f.created_at)!,
    commentId: (f.comment_id as Id | null) ?? null, version: Number(f.version ?? 1), lineageId: ((f.version_of as Id | null) ?? f.id) as Id,
    versionCount: 1, restoredFrom: (f.restored_from as Id | null) ?? null, uploadedByName: (f.uploader_name as string | null) ?? null,
    held: inValue, inValue,
  };
}
const viewOnly = ({ inValue: _drop, ...v }: FileView & { inValue: boolean }): FileView => v;

async function lineageOf(tx: Tx, recordId: Id, fieldId: Id | null, lineageId: Id): Promise<Array<FileView & { inValue: boolean }>> {
  const r = await rows<Record<string, unknown>>(tx, sql`
    ${FILE_SELECT} WHERE f.record_id = ${recordId} AND f.field_id IS NOT DISTINCT FROM ${fieldId}::uuid AND (f.id = ${lineageId} OR f.version_of = ${lineageId}) ORDER BY f.version DESC`);
  return r.map(fileViewFrom).map((v) => ({ ...v, versionCount: r.length }));
}

/**
 * In a field, the version the field's value holds (so an undo brings the old one back as current);
 * otherwise the newest.
 */
function currentOf<T extends { version: number; inValue: boolean }>(versions: readonly T[]): T {
  const newest = versions.reduce((a, b) => (b.version > a.version ? b : a));
  return versions.filter((v) => v.inValue).reduce<T | null>((a, b) => (!a || b.version > a.version ? b : a), null) ?? newest;
}

/** The current version of each lineage, oldest first. Never one in a file field hidden from the reader. */
export async function listFiles(tx: Tx, actor: Actor, recordId: Id): Promise<FileView[]> {
  const { rec, scope } = await readableCard(tx, actor, recordId);
  const r = (await rows<Record<string, unknown>>(tx, sql`${FILE_SELECT} WHERE f.record_id = ${rec.row.id} ORDER BY f.created_at, f.id`))
    .map(fileViewFrom).filter((f) => !f.fieldId || !fieldHidden(scope, f.fieldId));
  const byLineage = new Map<Id, Array<FileView & { inValue: boolean }>>();
  for (const f of r) byLineage.set(f.lineageId, [...(byLineage.get(f.lineageId) ?? []), f]);
  const shown = [...byLineage.values()].map((vs) => ({ ...currentOf(vs), versionCount: vs.length }));
  // In the order the lineages began.
  const first = new Map([...byLineage].map(([k, vs]) => [k, vs[0]!]));
  return shown.sort((a, b) => cmp(first.get(a.lineageId)!, first.get(b.lineageId)!)).map(viewOnly);
}
const cmp = (a: FileView, b: FileView) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export interface FileVersions { current: Id; versions: FileView[] }

/**
 * Newest first. Never in a field hidden from the reader; unknown and unreadable answer the same
 * `not_found`.
 */
export async function listFileVersions(tx: Tx, actor: Actor, fileId: Id): Promise<FileVersions> {
  const f = isUuid(fileId)
    ? await one<Record<string, unknown>>(tx, sql`${FILE_SELECT} WHERE f.id = ${fileId} AND f.workspace_id = ${actor.principal.workspaceId}`)
    : undefined;
  const missing = () => new DomainError("not_found", "That file doesn't exist or you can't see it.");
  if (!f) throw missing();
  const { scope } = await readableCard(tx, actor, f.record_id as Id).catch((e) => {
    throw isDomainError(e) && e.code === "not_found" ? missing() : e;
  });
  if (f.field_id && fieldHidden(scope, f.field_id as Id)) throw missing();
  const lineage = await lineageOf(tx, f.record_id as Id, f.field_id as Id | null, (f.version_of as Id | null) ?? (f.id as Id));
  return { current: currentOf(lineage).id, versions: lineage.map(viewOnly) };
}

/**
 * Unknown and unreadable answer the same `not_found`. Serve the bytes as an attachment
 * (Content-Disposition) with `nosniff`.
 */
export async function readFile(tx: Tx, actor: Actor, fileId: Id): Promise<FileView & { bytes: Buffer }> {
  const f = isUuid(fileId)
    ? await one<Record<string, unknown>>(tx, sql`${FILE_SELECT} WHERE f.id = ${fileId} AND f.workspace_id = ${actor.principal.workspaceId}`)
    : undefined;
  const missing = () => new DomainError("not_found", "That file doesn't exist or you can't see it.");
  if (!f) throw missing();
  const { scope } = await readableCard(tx, actor, f.record_id as Id).catch((e) => {
    throw isDomainError(e) && e.code === "not_found" ? missing() : e;
  });
  // Answered exactly like a missing one.
  if (f.field_id && fieldHidden(scope, f.field_id as Id)) throw missing();
  return { ...viewOnly(fileViewFrom(f)), bytes: await objectStore().get(f.storage_key as string) };
}
