import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import type { Resolver } from "@/lib/changesets/execute";
import type { OpOf } from "@/lib/changesets/ops";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { MAX_DASHBOARD_BOARDS, MAX_WIDGETS, validateWidget } from "@/lib/dashboards/model";
import type { WidgetKind } from "@/lib/dashboards/types";
import { createTemplate, getTemplateVersion, publishTemplateVersion, setTemplateArchived } from "@/lib/documents/templates";
import { one, rows, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";

/**
 * Runs as the System actor inside the change set's transaction, in preview and apply alike; who may make
 * the change was decided by the proposal layer.
 */

export type ConfigEntityOp =
  | OpOf<"create_document_template"> | OpOf<"update_document_template"> | OpOf<"archive_document_template"> | OpOf<"restore_document_template">
  | OpOf<"create_email_template"> | OpOf<"update_email_template"> | OpOf<"archive_email_template"> | OpOf<"restore_email_template">
  | OpOf<"create_dashboard"> | OpOf<"update_dashboard"> | OpOf<"archive_dashboard"> | OpOf<"restore_dashboard">;

export interface ConfigEntityContext {
  tx: Tx; workspaceId: Id; system: Actor;
  /** The approving person. */
  defaultOwnerId: Id | null;
}

const invalid = (m: string, details?: Record<string, unknown>) => new DomainError("validation", m, details);
const unknown = (what: string, key: string) => invalid(`There's no ${what} "${key}".`, { code: "unknown_reference" });

async function bump(tx: Tx, ws: Id): Promise<void> {
  await tx.execute(sql`SELECT id FROM workspace WHERE id = ${ws} FOR NO KEY UPDATE`);
  await tx.execute(sql`UPDATE workspace SET config_revision = config_revision + 1 WHERE id = ${ws}`);
}

async function documentTemplate(tx: Tx, ws: Id, key: string) {
  const t = await one<{ id: Id; current_version: number; archived: boolean }>(tx, sql`
    SELECT id, current_version, archived_at IS NOT NULL AS archived FROM document_template WHERE workspace_id = ${ws} AND key = ${key}`);
  if (!t) throw unknown("document template", key);
  return t;
}

async function emailTemplateRow(tx: Tx, ws: Id, key: string) {
  const t = await one<{ id: Id; archived: boolean }>(tx, sql`
    SELECT id, archived_at IS NOT NULL AS archived FROM email_template WHERE workspace_id = ${ws} AND key = ${key}`);
  if (!t) throw unknown("email template", key);
  return t;
}

/** A live automation's current version that sends this template would fail at that step. */
async function assertEmailTemplateUnused(tx: Tx, ws: Id, id: Id): Promise<void> {
  const used = await rows<{ key: string }>(tx, sql`
    SELECT a.key FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
    WHERE a.workspace_id = ${ws} AND a.archived_at IS NULL
      AND jsonb_path_exists(v.definition, 'strict $.** ? (@.kind == "send_email" && @.template == $id)', jsonb_build_object('id', ${id}::text))
    ORDER BY a.key LIMIT 5`);
  if (used.length) throw invalid(`Automation ${used.map((u) => `"${u.key}"`).join(", ")} sends this email template: change or archive it first.`, { code: "dependent_automation" });
}

type WidgetOp = OpOf<"create_dashboard">["widgets"][number];

async function dashboardRow(tx: Tx, ws: Id, key: string) {
  const d = await one<{ id: Id; owner_id: Id; archived: boolean }>(tx, sql`
    SELECT id, owner_id, archived_at IS NOT NULL AS archived FROM dashboard WHERE workspace_id = ${ws} AND key = ${key} FOR NO KEY UPDATE`);
  if (!d) throw unknown("dashboard", key);
  return d;
}

/**
 * Validated as their owner reads the boards. The proposer must be able to read each board too: one they
 * can't is unknown.
 */
async function writeWidgets(tx: Tx, r: Resolver, dashboardId: Id, ownerId: Id, widgets: WidgetOp[]): Promise<void> {
  if (widgets.length > MAX_WIDGETS) throw invalid(`A dashboard holds at most ${MAX_WIDGETS} widgets.`);
  const owner = await loadActor(tx, ownerId, { channel: "ui" });
  const scope = await loadAccessScope(tx, owner);
  let boards = 0;
  await tx.execute(sql`DELETE FROM dashboard_widget WHERE dashboard_id = ${dashboardId}`);
  for (const [i, w] of widgets.entries()) {
    const raw = { ...w.definition } as Record<string, unknown>;
    const source = { ...((raw.source ?? {}) as Record<string, unknown>) };
    const keys = Array.isArray(source.boards) ? source.boards : [];
    const boardIds: Id[] = [];
    for (const k of keys) {
      if (typeof k !== "string") throw invalid("A widget names its boards by key.");
      boardIds.push((await r.board(k)).id);
    }
    delete source.boards;
    let definition;
    try {
      definition = await validateWidget(tx, scope, w.kind as WidgetKind, { ...raw, source: { ...source, boardIds } });
    } catch (e) {
      if (e instanceof DomainError && e.code === "not_found") throw invalid(`Widget "${w.title}": the dashboard's owner can't read one of its boards.`);
      throw e;
    }
    boards += definition.source.boardIds.length;
    await tx.execute(sql`
      INSERT INTO dashboard_widget (id, dashboard_id, kind, title, position, definition)
      VALUES (${newId()}, ${dashboardId}, ${w.kind}, ${w.title}, ${i}, ${JSON.stringify(definition)}::jsonb)`);
  }
  if (boards > MAX_DASHBOARD_BOARDS) throw invalid(`A dashboard's widgets cover at most ${MAX_DASHBOARD_BOARDS} boards between them.`);
}

export async function applyConfigEntityOp(o: ConfigEntityContext, r: Resolver, op: ConfigEntityOp): Promise<void> {
  const { tx, workspaceId: ws, system } = o;
  const ctx = { tx, actor: system };
  await bump(tx, ws);
  switch (op.op) {
    case "create_document_template": {
      const t = await createTemplate(ctx, { key: op.key, name: op.name, objectType: (await r.type(op.objectType)).id });
      await publishTemplateVersion(ctx, { templateId: t.id, body: op.body, css: op.css ?? "", page: op.page ?? {} });
      return;
    }
    case "update_document_template": {
      const t = await documentTemplate(tx, ws, op.key);
      if (t.archived) throw invalid(`Document template "${op.key}" is archived.`);
      if (op.set.name !== undefined) await tx.execute(sql`UPDATE document_template SET name = ${op.set.name} WHERE id = ${t.id}`);
      if (op.set.body !== undefined || op.set.css !== undefined || op.set.page !== undefined) {
        const cur = t.current_version ? await getTemplateVersion(tx, system, t.id, t.current_version) : null;
        const body = op.set.body ?? cur?.body;
        if (body === undefined) throw invalid(`Document template "${op.key}" has no body yet: give one.`);
        await publishTemplateVersion(ctx, { templateId: t.id, body, css: op.set.css ?? cur?.css ?? "", page: op.set.page ?? cur?.page ?? {} });
      }
      return;
    }
    case "archive_document_template":
    case "restore_document_template": {
      const t = await documentTemplate(tx, ws, op.key);
      const archive = op.op === "archive_document_template";
      if (t.archived === archive) throw invalid(`Document template "${op.key}" is already ${archive ? "archived" : "active"}.`);
      await setTemplateArchived(ctx, { templateId: t.id, archived: archive });
      return;
    }

    case "create_email_template": {
      const r2 = await rows(tx, sql`
        INSERT INTO email_template (id, workspace_id, key, name, subject, body, created_by)
        VALUES (${newId()}, ${ws}, ${op.key}, ${op.name}, ${op.subject}, ${op.body}, ${system.principal.id})
        ON CONFLICT (workspace_id, key) DO NOTHING RETURNING id`);
      if (!r2.length) throw invalid(`There's already an email template "${op.key}".`, { code: "duplicate_key" });
      return;
    }
    case "update_email_template": {
      const t = await emailTemplateRow(tx, ws, op.key);
      if (t.archived) throw invalid(`Email template "${op.key}" is archived.`);
      await tx.execute(sql`
        UPDATE email_template SET name = COALESCE(${op.set.name ?? null}, name), subject = COALESCE(${op.set.subject ?? null}, subject),
          body = COALESCE(${op.set.body ?? null}, body) WHERE id = ${t.id}`);
      return;
    }
    case "archive_email_template":
    case "restore_email_template": {
      const t = await emailTemplateRow(tx, ws, op.key);
      const archive = op.op === "archive_email_template";
      if (t.archived === archive) throw invalid(`Email template "${op.key}" is already ${archive ? "archived" : "active"}.`);
      if (archive) await assertEmailTemplateUnused(tx, ws, t.id);
      await tx.execute(sql`UPDATE email_template SET archived_at = ${archive ? sql`now()` : sql`NULL`} WHERE id = ${t.id}`);
      return;
    }

    case "create_dashboard": {
      const ownerId = op.owner ? (await r.principal(op.owner, { memberOnly: true })).id : o.defaultOwnerId;
      if (!ownerId) throw invalid(`Dashboard ${op.key} needs an owner.`);
      const id = newId();
      const r2 = await rows(tx, sql`
        INSERT INTO dashboard (id, workspace_id, owner_id, name, visibility, key)
        VALUES (${id}, ${ws}, ${ownerId}, ${op.name}, 'workspace', ${op.key})
        ON CONFLICT (workspace_id, key) WHERE key IS NOT NULL DO NOTHING RETURNING id`);
      if (!r2.length) throw invalid(`There's already a dashboard "${op.key}".`, { code: "duplicate_key" });
      await writeWidgets(tx, r, id, ownerId, op.widgets);
      return;
    }
    case "update_dashboard": {
      const d = await dashboardRow(tx, ws, op.key);
      if (d.archived) throw invalid(`Dashboard "${op.key}" is archived.`);
      if (op.set.name !== undefined) await tx.execute(sql`UPDATE dashboard SET name = ${op.set.name}, updated_at = now() WHERE id = ${d.id}`);
      if (op.set.widgets !== undefined) {
        await writeWidgets(tx, r, d.id, d.owner_id, op.set.widgets);
        await tx.execute(sql`UPDATE dashboard SET updated_at = now() WHERE id = ${d.id}`);
      }
      return;
    }
    case "archive_dashboard":
    case "restore_dashboard": {
      const d = await dashboardRow(tx, ws, op.key);
      const archive = op.op === "archive_dashboard";
      if (d.archived === archive) throw invalid(`Dashboard "${op.key}" is already ${archive ? "archived" : "active"}.`);
      await tx.execute(sql`UPDATE dashboard SET archived_at = ${archive ? sql`now()` : sql`NULL`}, updated_at = now() WHERE id = ${d.id}`);
      return;
    }
  }
}
