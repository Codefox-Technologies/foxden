import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "@/lib/access/actor";
import { assertCanWrite, recordAccessView } from "@/lib/access/decision";
import { notifiable, readableCard } from "@/lib/core/card/access";
import { notificationPrefsOf } from "@/lib/core/preferences/store";
import { wantsNotice } from "@/lib/core/preferences/keys";
import { DomainError, notFound } from "@/lib/core/errors";
import { lockForWrite, type CommandContext } from "@/lib/core/records/commands";
import type { Id } from "@/lib/core/types";
import { one, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { actingAs, actingFrom } from "@/lib/jobs/acting";
import { enqueueJob } from "@/lib/jobs/service";
import { queuePush } from "@/lib/push/queue";
import { objectStore } from "@/lib/storage";
import { renderedView, RENDERED_SELECT, type RenderedDocumentView } from "./read";
import { renderer, type RenderOutput } from "./renderer";
import { gatherSnapshot, sha256, type Snapshot } from "./snapshot";
import { composeDocument, parseTemplate, referencedPaths, TemplateError, type PageSettingsT } from "./template";
import { getTemplateVersion } from "./templates";
import { documentAiText } from "@/lib/ai/step/leave";

/**
 * Three steps, so the slow one holds no lock:
 * prepare: in a read snapshot, AS the triggering principal, through access
 * render: the isolated renderer turns the HTML into a PDF
 * store: in a command transaction, with the record re-checked under its row lock (the principal may have
 * lost access meanwhile)
 */

export interface PreparedRender {
  workspaceId: Id; recordId: Id; templateId: Id; templateVersion: number;
  name: string; html: string; page: PageSettingsT; snapshot: Snapshot;
}

/** The same write as attaching a file to the card. */
async function assertCanAttach(tx: Tx, actor: Actor, recordId: Id): Promise<{ displayId: string; objectTypeId: Id }> {
  const { scope, defs, rec } = await readableCard(tx, actor, recordId);
  const view = recordAccessView(defs, rec.row);
  assertCanWrite(scope, "comment", view, view);
  if (rec.row.archivedAt) throw new DomainError("validation", "This record is archived. Restore it first.");
  return { displayId: rec.row.displayId, objectTypeId: defs.id };
}

export async function prepareRender(tx: Tx, actor: Actor, input: { recordId: unknown; templateId: unknown }): Promise<PreparedRender> {
  if (!isUuid(input.recordId)) throw notFound();
  const recordId = input.recordId;
  // An unreadable record is not_found before anything about the template is said.
  const rec = await assertCanAttach(tx, actor, recordId);
  if (!isUuid(input.templateId)) throw notFound("document template");
  const t = await one<{ id: Id; name: string; object_type_id: Id; current_version: number; archived_at: unknown }>(tx, sql`
    SELECT id, name, object_type_id, current_version, archived_at FROM document_template
    WHERE id = ${input.templateId} AND workspace_id = ${actor.principal.workspaceId}`);
  if (!t) throw notFound("document template");
  if (t.archived_at) throw new DomainError("validation", "This document template is archived.");
  if (!t.current_version) throw new DomainError("validation", "This document template has no published version yet.");
  if (t.object_type_id !== rec.objectTypeId) throw new DomainError("validation", "This template is for a different record type.");
  const version = (await getTemplateVersion(tx, actor, t.id, Number(t.current_version)))!;

  let html: string;
  let snapshot: Snapshot;
  try {
    const ast = parseTemplate(version.body);
    const paths = referencedPaths(ast);
    snapshot = await gatherSnapshot(tx, actor, recordId, paths);
    // Recorded with the snapshot: the PDF never changes.
    snapshot.refs.ai = await documentAiText(tx, actor.principal.workspaceId, snapshot.refs.records.map((r) => r.id), printedFieldKeys(paths));
    const renderedOn = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date());
    html = composeDocument({ ast, css: version.css, title: `${t.name} ${rec.displayId}`, data: { ...snapshot.data, rendered_on: renderedOn } });
  } catch (e) {
    if (e instanceof TemplateError) throw new DomainError("validation", e.message);
    throw e;
  }
  const name = `${t.name} ${rec.displayId}.pdf`.replace(/[\u0000-\u001f\u007f/\\]/g, "").slice(0, 200);
  return {
    workspaceId: actor.principal.workspaceId, recordId, templateId: t.id, templateVersion: version.version,
    name, html, page: version.page, snapshot,
  };
}

/**
 * Whatever follows a `fields` segment in any of its paths. Every record in the document is judged on each
 * of these keys, which is at least what it prints.
 */
function printedFieldKeys(paths: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const p of paths) {
    const segs = p.split(".");
    for (let i = 0; i < segs.length - 1; i++) if (segs[i] === "fields") out.add(segs[i + 1]!);
  }
  return out;
}

/** With an `effectId`, a second call returns the first document instead of making another. */
export async function storeRender(ctx: CommandContext, prepared: PreparedRender, out: RenderOutput, effectId?: string): Promise<RenderedDocumentView> {
  const { tx, actor } = ctx;
  if (effectId) {
    // Two holders of the same effect wait here, and the second finds the first's row.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`rendered_document:${effectId}`}, 0))`);
    const existing = await one<Record<string, unknown>>(tx, sql`${RENDERED_SELECT} WHERE d.effect_id = ${effectId}`);
    if (existing) return renderedView(existing);
  }
  // Under the record's row lock: still readable, still attachable, not archived.
  const { scope, rec, view } = await lockForWrite(ctx, prepared.recordId);
  assertCanWrite(scope, "comment", view, view);
  if (rec.row.archivedAt) throw new DomainError("validation", "This record is archived. Restore it first.");
  if (out.pages < 1 || out.pages > 50) throw new DomainError("validation", "The document is longer than 50 pages.");

  const id = newId();
  const storageKey = `documents/${id}.pdf`;
  const store = objectStore();
  await store.put(storageKey, out.pdf);
  try {
    await tx.execute(sql`
      INSERT INTO rendered_document (id, workspace_id, record_id, template_id, template_version, snapshot_sha256, snapshot_refs,
        name, storage_key, size_bytes, pdf_sha256, page_count, rendered_by, effect_id, created_at)
      VALUES (${id}, ${prepared.workspaceId}, ${prepared.recordId}, ${prepared.templateId}, ${prepared.templateVersion},
        ${prepared.snapshot.sha256}, ${JSON.stringify(prepared.snapshot.refs)}::jsonb, ${prepared.name}, ${storageKey},
        ${out.pdf.length}, ${sha256(out.pdf)}, ${out.pages}, ${actor.principal.id}, ${effectId ?? null},
        ${(ctx.now ?? new Date()).toISOString()}::timestamptz)`);
  } catch (e) {
    await store.delete(storageKey);
    throw e;
  }
  return renderedView((await one<Record<string, unknown>>(tx, sql`${RENDERED_SELECT} WHERE d.id = ${id}`))!);
}

export async function renderDocumentNow(actor: Actor, input: { recordId: unknown; templateId: unknown }, effectId?: string): Promise<RenderedDocumentView> {
  if (effectId) {
    // A re-delivered job finds its document instead of making another.
    const done = await withReadSnapshot((tx) => one<Record<string, unknown>>(tx, sql`${RENDERED_SELECT} WHERE d.effect_id = ${effectId}`));
    if (done) return renderedView(done);
  }
  const prepared = await withReadSnapshot((tx) => prepareRender(tx, actor, input));
  const out = await renderer().render(prepared.html, prepared.page);
  return withCommandTx((tx) => storeRender({ tx, actor }, prepared, out, effectId));
}

/** Per person, waiting at once. */
export const MAX_PENDING_RENDERS = 5;

/**
 * The checks run now, so the answer is immediate; the render runs on the worker (the only process that can
 * reach the renderer) as that person, with their access at RUN time.
 */
export async function requestRender(ctx: CommandContext, input: { recordId: unknown; templateId: unknown }): Promise<{ jobId: string }> {
  if (!isUuid(input.recordId)) throw notFound();
  const rec = await assertCanAttach(ctx.tx, ctx.actor, input.recordId);
  if (!isUuid(input.templateId)) throw notFound("document template");
  const t = await one<{ ok: boolean; object_type_id: Id }>(ctx.tx, sql`
    SELECT object_type_id, (archived_at IS NULL AND current_version > 0) AS ok FROM document_template
    WHERE id = ${input.templateId} AND workspace_id = ${ctx.actor.principal.workspaceId}`);
  if (!t) throw notFound("document template");
  if (!t.ok) throw new DomainError("validation", "This document template can't be used.");
  if (t.object_type_id !== rec.objectTypeId) throw new DomainError("validation", "This template is for a different record type.");
  // Serialised per person, so the count holds.
  await ctx.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`document.render:${ctx.actor.principal.id}`}, 0))`);
  const pending = await one<{ n: number }>(ctx.tx, sql`
    SELECT count(*)::int AS n FROM job_outbox WHERE kind = 'document.render' AND status IN ('pending', 'running', 'failed')
      AND payload->'acting'->>'principalId' = ${ctx.actor.principal.id}`);
  if ((pending?.n ?? 0) >= MAX_PENDING_RENDERS)
    throw new DomainError("rate_limited", `You already have ${MAX_PENDING_RENDERS} documents rendering. Try again when they're done.`);
  const jobId = await enqueueJob(ctx.tx, "document.render", {
    acting: actingAs(ctx.actor), recordId: input.recordId, templateId: input.templateId,
  }, { maxAttempts: 3, queue: "documents" });
  return { jobId: jobId! };
}

const NOT_MADE = "Something went wrong while it was being made. Try again later.";

/**
 * For a render that will not be tried again. Whoever asked is told in their inbox, unless they can't read
 * the record any more. Once per job.
 */
export async function renderRefused(jobId: string, payload: Record<string, unknown>, why: string = NOT_MADE): Promise<void> {
  const { principalId } = actingFrom(payload);
  const recordId = payload.recordId as Id;
  await withCommandTx(async (tx) => {
    await tx.execute(sql`UPDATE job_outbox SET payload = payload || ${JSON.stringify({ refused: why })}::jsonb WHERE id = ${jobId}`);
    const actor = await loadActor(tx, principalId, { channel: "ui" });
    const card = await readableCard(tx, actor, recordId).catch(() => null);
    if (!card || !(await notifiable(tx, card.defs, card.rec.row, principalId))) return;
    if (!wantsNotice(await notificationPrefsOf(tx, principalId), "automation", "inbox")) return;
    const name = (await one<{ name: string }>(tx, sql`SELECT name FROM document_template WHERE id = ${payload.templateId}`))?.name ?? "A document";
    const r = await one(tx, sql`
      INSERT INTO notification (id, workspace_id, recipient_id, record_id, event_id, kind, message, actor_id, effect_id)
      SELECT ${newId()}, ${card.rec.row.workspaceId}, ${principalId}, ${recordId}, max(id), 'automation', ${`${name} wasn't made. ${why}`}, ${principalId}, ${`render:${jobId}`}
      FROM record_event WHERE record_id = ${recordId} HAVING max(id) IS NOT NULL
      ON CONFLICT (recipient_id, effect_id) WHERE effect_id IS NOT NULL DO NOTHING RETURNING id`);
    if (r) await queuePush(tx, principalId, recordId);
  });
}

export interface RenderRequest { id: string; template: string; state: "waiting" | "failed"; why: string | null }

/** Their own, from the last day, while it is being made or if it failed; null once it is there. */
export async function latestRequest(tx: Tx, actor: Actor, recordId: Id): Promise<RenderRequest | null> {
  const j = await one<{ id: string; status: string; refused: string | null; template: string; made: boolean }>(tx, sql`
    SELECT j.id, j.status, j.payload->>'refused' AS refused, t.name AS template,
      EXISTS (SELECT 1 FROM rendered_document d WHERE d.effect_id = 'job:' || j.id) AS made
    FROM job_outbox j JOIN document_template t ON t.id::text = j.payload->>'templateId'
    WHERE j.kind = 'document.render' AND j.created_at > now() - interval '1 day' AND j.payload->>'recordId' = ${recordId}
      AND j.payload->'acting'->>'principalId' = ${actor.principal.id}
    ORDER BY j.created_at DESC, j.id DESC LIMIT 1`);
  if (!j || j.made) return null;
  const failed = j.refused !== null || j.status === "dead" || j.status === "done";
  return { id: j.id, template: j.template, state: failed ? "failed" : "waiting", why: failed ? j.refused ?? NOT_MADE : null };
}
