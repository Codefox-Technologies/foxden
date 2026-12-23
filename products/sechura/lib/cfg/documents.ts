import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import { ident } from "@/lib/core/ddl/manager";
import { loadTypeDefs } from "@/lib/core/defs";
import { requireCapability } from "@/lib/access/capabilities";
import { readableCard } from "@/lib/core/card/access";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { gatherSnapshot } from "@/lib/documents/snapshot";
import { composeDocument, parseTemplate, referencedPaths, TemplateError } from "@/lib/documents/template";
import { getTemplate } from "@/lib/documents/templates";

/**
 * The preview uses a snapshot gathered AS the editor, so it shows exactly what they could render, never
 * more. A template of a type the reader can't see is `not_found`.
 */

/** Composed and sanitised as a real render. Template managers only. */
export async function previewTemplate(tx: Tx, actor: Actor, input: { templateId: unknown; recordId: unknown; body: unknown; css?: unknown }): Promise<{ html: string }> {
  requireCapability(actor, "config.approve");
  if (!isUuid(input.recordId)) throw notFound();
  // An unreadable record is not_found before anything about the template is said.
  const { defs, rec } = await readableCard(tx, actor, input.recordId);
  const { template } = await getTemplate(tx, actor, input.templateId);
  if (template.objectTypeId !== defs.id) throw new DomainError("validation", "Pick a record of the template's type.");
  if (typeof input.body !== "string" || !input.body.trim()) throw new DomainError("validation", "The template body is empty.", { field: "body" });
  const css = typeof input.css === "string" ? input.css : "";
  try {
    const ast = parseTemplate(input.body);
    const snapshot = await gatherSnapshot(tx, actor, input.recordId, referencedPaths(ast));
    const renderedOn = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date());
    return { html: composeDocument({ ast, css, title: `${template.name} ${rec.row.displayId}`, data: { ...snapshot.data, rendered_on: renderedOn } }) };
  } catch (e) {
    if (e instanceof TemplateError) throw new DomainError("validation", e.message, { field: /stylesheet/.test(e.message) ? "css" : "body", offset: e.offset });
    throw e;
  }
}

export interface TemplateVersionSummary { version: number; createdAt: Date; createdBy: string; sourceSha256: string }

export async function listTemplateVersions(tx: Tx, actor: Actor, templateId: unknown): Promise<TemplateVersionSummary[]> {
  const { template } = await getTemplate(tx, actor, templateId);
  const r = await rows<{ version: number; created_at: unknown; created_by: string; source_sha256: string }>(tx, sql`
    SELECT v.version, v.created_at, COALESCE(p.email, p.name) AS created_by, v.source_sha256
    FROM document_template_version v JOIN principal p ON p.id = v.created_by
    WHERE v.template_id = ${template.id} ORDER BY v.version DESC`);
  return r.map((x) => ({ version: Number(x.version), createdAt: toDate(x.created_at)!, createdBy: x.created_by, sourceSha256: x.source_sha256 }));
}

/** Only records the editor can read, newest first. */
export async function previewCandidates(tx: Tx, actor: Actor, templateId: unknown, limit = 25): Promise<Array<{ id: Id; label: string }>> {
  requireCapability(actor, "config.approve");
  const { template } = await getTemplate(tx, actor, templateId);
  const defs = await loadTypeDefs(tx, template.objectTypeId);
  const scope = await loadAccessScope(tx, actor);
  const r = await rows<{ id: Id; number: string; title: string }>(tx, sql`
    SELECT r.id, r.number::text AS number, r.title FROM ${ident(defs.tableName)} r
    WHERE r.archived_at IS NULL AND ${recordReadPredicate(scope, defs, "r")}
    ORDER BY r.created_at DESC, r.id LIMIT ${Math.min(Math.max(limit, 1), 100)}`);
  return r.map((x) => ({ id: x.id, label: `${defs.numberPrefix}-${x.number} ${x.title}` }));
}
