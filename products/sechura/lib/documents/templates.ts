import { sql } from "drizzle-orm";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { capabilitiesOf, requireCapability } from "@/lib/access/capabilities";
import { visibleTypeIds } from "@/lib/api/lookups";
import { DomainError, notFound } from "@/lib/core/errors";
import type { CommandContext } from "@/lib/core/records/commands";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { canonicalJson, sha256 } from "./snapshot";
import { checkTemplateCss, PageSettings, parseTemplate, TemplateError, type PageSettingsT } from "./template";
import { assertNoLiveRunsUse } from "@/lib/automations/engine/live-refs";

/**
 * Managed by admins (`config.approve`, so never over a machine credential), read by anyone who can read
 * records. Every publish is a NEW immutable version, validated BEFORE it is stored, so a stored version
 * always renders (data permitting).
 */

export interface TemplateView {
  id: Id; key: string; name: string; objectTypeId: Id; objectTypeKey: string;
  currentVersion: number; archivedAt: Date | null; createdAt: Date;
}
export interface TemplateVersionView {
  templateId: Id; version: number; body: string; css: string; page: PageSettingsT; sourceSha256: string; createdAt: Date; createdBy: Id;
}

const invalid = (message: string, details?: Record<string, unknown>) => new DomainError("validation", message, details);

function templateView(r: Record<string, unknown>): TemplateView {
  return {
    id: r.id as Id, key: r.key as string, name: r.name as string, objectTypeId: r.object_type_id as Id,
    objectTypeKey: r.object_type_key as string, currentVersion: Number(r.current_version),
    archivedAt: toDate(r.archived_at), createdAt: toDate(r.created_at)!,
  };
}

const SELECT = sql`SELECT t.*, ot.key AS object_type_key FROM document_template t JOIN object_type ot ON ot.id = t.object_type_id`;

export async function createTemplate(ctx: CommandContext, input: { key: unknown; name: unknown; objectType: unknown }): Promise<TemplateView> {
  requireCapability(ctx.actor, "config.approve");
  const ws = ctx.actor.principal.workspaceId;
  if (typeof input.key !== "string" || !ENTITY_KEY_RE.test(input.key)) throw invalid("The key must be lowercase letters, digits and underscores.", { field: "key" });
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 200) throw invalid("The name must be 1–200 characters.", { field: "name" });
  if (typeof input.objectType !== "string") throw invalid("Say which record type it renders.", { field: "objectType" });
  const ot = await one<{ id: Id }>(ctx.tx, sql`
    SELECT id FROM object_type WHERE workspace_id = ${ws} AND archived_at IS NULL
      AND (key = ${input.objectType} ${isUuid(input.objectType) ? sql`OR id = ${input.objectType}` : sql``})`);
  if (!ot) throw invalid("There's no such record type.", { field: "objectType" });
  const id = newId();
  const r = await one<{ id: Id }>(ctx.tx, sql`
    INSERT INTO document_template (id, workspace_id, key, name, object_type_id, created_by)
    VALUES (${id}, ${ws}, ${input.key}, ${name}, ${ot.id}, ${ctx.actor.principal.id})
    ON CONFLICT (workspace_id, key) DO NOTHING RETURNING id`);
  if (!r) throw new DomainError("unique_violation", "A document template with that key already exists.", { field: "key" });
  return (await getTemplate(ctx.tx, ctx.actor, id)).template;
}

export async function publishTemplateVersion(
  ctx: CommandContext,
  input: { templateId: unknown; body: unknown; css?: unknown; page?: unknown },
): Promise<TemplateVersionView> {
  requireCapability(ctx.actor, "config.approve");
  if (!isUuid(input.templateId)) throw notFound("document template");
  const t = await one<{ current_version: number; archived_at: unknown }>(ctx.tx, sql`
    SELECT current_version, archived_at FROM document_template
    WHERE id = ${input.templateId} AND workspace_id = ${ctx.actor.principal.workspaceId} FOR UPDATE`);
  if (!t) throw notFound("document template");
  if (t.archived_at) throw invalid("This template is archived.");
  if (typeof input.body !== "string" || !input.body.trim()) throw invalid("The template body is empty.", { field: "body" });
  const css = input.css === undefined ? "" : input.css;
  if (typeof css !== "string") throw invalid("The stylesheet must be text.", { field: "css" });
  try {
    parseTemplate(input.body);
    checkTemplateCss(css);
  } catch (e) {
    if (e instanceof TemplateError) throw invalid(e.message, { field: /stylesheet/.test(e.message) ? "css" : "body", offset: e.offset });
    throw e;
  }
  const parsedPage = PageSettings.safeParse(input.page ?? {});
  if (!parsedPage.success) throw invalid("The page settings are invalid.", { field: "page" });
  const page = parsedPage.data;
  // Past every version, not the current one: a portable import adds history versions above it.
  const version = (await one<{ v: number }>(ctx.tx, sql`
    SELECT COALESCE(max(version), 0)::int + 1 AS v FROM document_template_version WHERE template_id = ${input.templateId}`))!.v;
  const sourceSha256 = sha256(canonicalJson({ body: input.body, css, page }));
  await ctx.tx.execute(sql`
    INSERT INTO document_template_version (template_id, version, body, css, page, source_sha256, created_by)
    VALUES (${input.templateId}, ${version}, ${input.body}, ${css}, ${JSON.stringify(page)}::jsonb, ${sourceSha256}, ${ctx.actor.principal.id})`);
  await ctx.tx.execute(sql`UPDATE document_template SET current_version = ${version} WHERE id = ${input.templateId}`);
  return (await getTemplateVersion(ctx.tx, ctx.actor, input.templateId, version))!;
}

export async function setTemplateArchived(ctx: CommandContext, input: { templateId: unknown; archived: boolean }): Promise<void> {
  requireCapability(ctx.actor, "config.approve");
  if (!isUuid(input.templateId)) throw notFound("document template");
  // A live run that will render this template would fail at that step.
  if (input.archived) await assertNoLiveRunsUse(ctx.tx, ctx.actor.principal.workspaceId, "documentTemplates", input.templateId, "this document template");
  const r = await one<{ id: Id }>(ctx.tx, sql`
    UPDATE document_template SET archived_at = ${input.archived ? sql`now()` : sql`NULL`}
    WHERE id = ${input.templateId} AND workspace_id = ${ctx.actor.principal.workspaceId} RETURNING id`);
  if (!r) throw notFound("document template");
}

/** Template managers see all (null); anyone else only types they have a readable board of. */
async function templateTypes(tx: Tx, actor: Actor): Promise<Set<Id> | null> {
  if (capabilitiesOf(actor).has("config.approve")) return null;
  return visibleTypeIds(await loadAccessScope(tx, actor));
}

export async function listTemplates(tx: Tx, actor: Actor, opts: { objectTypeId?: Id; includeArchived?: boolean } = {}): Promise<TemplateView[]> {
  requireCapability(actor, "records.read");
  const types = await templateTypes(tx, actor);
  const r = await rows<Record<string, unknown>>(tx, sql`
    ${SELECT} WHERE t.workspace_id = ${actor.principal.workspaceId}
    ${opts.objectTypeId ? sql`AND t.object_type_id = ${opts.objectTypeId}` : sql``}
    ${opts.includeArchived ? sql`` : sql`AND t.archived_at IS NULL`}
    ORDER BY t.name, t.id`);
  return r.map(templateView).filter((t) => !types || types.has(t.objectTypeId));
}

export async function getTemplate(tx: Tx, actor: Actor, templateId: unknown): Promise<{ template: TemplateView; current: TemplateVersionView | null }> {
  requireCapability(actor, "records.read");
  if (!isUuid(templateId)) throw notFound("document template");
  const r = await one<Record<string, unknown>>(tx, sql`${SELECT} WHERE t.id = ${templateId} AND t.workspace_id = ${actor.principal.workspaceId}`);
  if (!r) throw notFound("document template");
  const template = templateView(r);
  const types = await templateTypes(tx, actor);
  if (types && !types.has(template.objectTypeId)) throw notFound("document template");
  return { template, current: template.currentVersion ? await getTemplateVersion(tx, actor, template.id, template.currentVersion) : null };
}

export async function getTemplateVersion(tx: Tx, actor: Actor, templateId: Id, version: number): Promise<TemplateVersionView | null> {
  const v = await one<Record<string, unknown>>(tx, sql`
    SELECT v.* FROM document_template_version v JOIN document_template t ON t.id = v.template_id
    WHERE v.template_id = ${templateId} AND v.version = ${version} AND t.workspace_id = ${actor.principal.workspaceId}`);
  if (!v) return null;
  return {
    templateId, version, body: v.body as string, css: v.css as string,
    page: PageSettings.parse(v.page), sourceSha256: v.source_sha256 as string,
    createdAt: toDate(v.created_at)!, createdBy: v.created_by as Id,
  };
}
