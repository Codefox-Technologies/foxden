import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { readableCard } from "@/lib/core/card/access";
import { DomainError, isDomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { objectStore } from "@/lib/storage";
import { canSeeRefs, type SnapshotRefs } from "./snapshot";

/**
 * A document holds data its RENDERER could read, so reading the record it is attached to isn't enough: a
 * reader must be able to read EVERY record its snapshot drew on and every computed value in it. Anything
 * else is absent from lists and `not_found` on fetch.
 */

export interface RenderedDocumentView {
  id: Id; recordId: Id; templateId: Id; templateVersion: number; templateName: string;
  name: string; sizeBytes: number; pageCount: number; pdfSha256: string; snapshotSha256: string;
  renderedBy: Id; renderedByName: string; effectId: string | null; createdAt: Date;
}

export const RENDERED_SELECT = sql`
  SELECT d.*, t.name AS template_name, p.name AS rendered_by_name
  FROM rendered_document d JOIN document_template t ON t.id = d.template_id JOIN principal p ON p.id = d.rendered_by`;

export function renderedView(d: Record<string, unknown>): RenderedDocumentView {
  return {
    id: d.id as Id, recordId: d.record_id as Id, templateId: d.template_id as Id, templateVersion: Number(d.template_version),
    templateName: d.template_name as string, name: d.name as string, sizeBytes: Number(d.size_bytes),
    pageCount: Number(d.page_count), pdfSha256: d.pdf_sha256 as string, snapshotSha256: d.snapshot_sha256 as string,
    renderedBy: d.rendered_by as Id, renderedByName: (d.rendered_by_name as string) ?? "", effectId: (d.effect_id as string | null) ?? null,
    createdAt: toDate(d.created_at)!,
  };
}

export async function listRenderedDocuments(tx: Tx, actor: Actor, recordId: Id): Promise<RenderedDocumentView[]> {
  const { scope, rec } = await readableCard(tx, actor, recordId);
  const r = await rows<Record<string, unknown>>(tx, sql`${RENDERED_SELECT} WHERE d.record_id = ${rec.row.id} ORDER BY d.created_at DESC, d.id DESC`);
  const out: RenderedDocumentView[] = [];
  for (const d of r) if (await canSeeRefs(tx, actor, d.snapshot_refs as SnapshotRefs, scope)) out.push(renderedView(d));
  return out;
}

/** Unknown, unreadable and too-revealing all answer the same `not_found`. */
export async function readRenderedDocument(tx: Tx, actor: Actor, id: unknown): Promise<RenderedDocumentView & { bytes: Buffer }> {
  const missing = () => new DomainError("not_found", "That document doesn't exist or you can't see it.");
  if (!isUuid(id)) throw missing();
  const d = await one<Record<string, unknown>>(tx, sql`${RENDERED_SELECT} WHERE d.id = ${id} AND d.workspace_id = ${actor.principal.workspaceId}`);
  if (!d) throw missing();
  const card = await readableCard(tx, actor, d.record_id as Id).catch((e) => {
    throw isDomainError(e) && e.code === "not_found" ? missing() : e;
  });
  if (!(await canSeeRefs(tx, actor, d.snapshot_refs as SnapshotRefs, card.scope))) throw missing();
  return { ...renderedView(d), bytes: await objectStore().get(d.storage_key as string) };
}
