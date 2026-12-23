import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf, requireCapability } from "@/lib/access/capabilities";
import { principalUses } from "@/lib/config/principals";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { newId, isUuid } from "@/lib/ids";
import { bundledTemplates } from "@/templates/catalog";
import type { Fixtures } from "@/templates/sample";
import { parseTemplateFile } from "./package";
import type { TemplateLook } from "./look";

/**
 * Each is a template package exactly as the shipped ones are, and using one is an ordinary install. Anyone
 * with `config.propose` sees and may save one. Archiving is its maker's or an admin's. A row is never
 * deleted: its key is an install's namespace.
 */

export type TemplateSource = "board" | "import" | "guided" | "assistant";

export interface WorkspaceTemplate {
  id: Id; key: string; name: string; version: string; source: TemplateSource;
  description: string; summary: string; look: TemplateLook;
  counts: { boards: number; views: number; automations: number; dashboards: number };
  /** Mapped onto this workspace's on install. */
  teams: string[];
  file: unknown; fixtures: Fixtures | null;
  createdBy: { id: Id; name: string }; createdAt: Date;
  /** Its maker, or an admin. */
  mayArchive: boolean;
}

interface Row { id: Id; key: string; name: string; source: TemplateSource; file: unknown; fixtures: Fixtures | null; created_by: Id; maker: string; created_at: unknown }

const firstSentence = (s: string) => (/^.*?[.!?](\s|$)/.exec(s)?.[0] ?? s).trim();

function viewOf(actor: Actor, r: Row): WorkspaceTemplate {
  const { meta, file } = parseTemplateFile(r.file);
  const admin = capabilitiesOf(actor).has("config.approve");
  return {
    id: r.id, key: r.key, name: meta.name, version: meta.version, source: r.source,
    description: meta.description ?? "", summary: meta.summary ?? firstSentence(meta.description ?? ""),
    look: { category: meta.category ?? "projects", icon: meta.icon ?? "grid", colour: meta.colour ?? "plum" },
    counts: {
      boards: file.boards?.length ?? 0, views: (file.boards ?? []).reduce((n, b) => n + (b.views?.length ?? 0), 0),
      automations: file.automations?.length ?? 0, dashboards: file.dashboards?.length ?? 0,
    },
    teams: principalUses(file).filter((u) => u.kind === "team").map((u) => u.ref).sort(),
    file: r.file, fixtures: r.fixtures, createdBy: { id: r.created_by, name: r.maker }, createdAt: toDate(r.created_at)!,
    mayArchive: admin || r.created_by === actor.principal.id,
  };
}

const SELECT = sql`SELECT t.id, t.key, t.name, t.source, t.file, t.fixtures, t.created_by, COALESCE(p.name, p.email, p.key) AS maker, t.created_at
  FROM workspace_template t JOIN principal p ON p.id = t.created_by`;

export async function listWorkspaceTemplates(actor: Actor): Promise<WorkspaceTemplate[]> {
  requireCapability(actor, "config.propose");
  const list = await withReadSnapshot((tx) => rows<Row>(tx, sql`${SELECT}
    WHERE t.workspace_id = ${actor.principal.workspaceId} AND t.archived_at IS NULL ORDER BY t.created_at DESC, t.id`));
  return list.map((r) => viewOf(actor, r));
}

export async function getWorkspaceTemplate(actor: Actor, key: unknown): Promise<WorkspaceTemplate> {
  requireCapability(actor, "config.propose");
  if (typeof key !== "string") throw notFound("template");
  const r = await withReadSnapshot((tx) => one<Row>(tx, sql`${SELECT}
    WHERE t.workspace_id = ${actor.principal.workspaceId} AND t.key = ${key} AND t.archived_at IS NULL`));
  if (!r) throw notFound("template");
  return viewOf(actor, r);
}

/** From its name, never a shipped template's or one this workspace ever used. */
async function freeKey(ws: Id, name: string): Promise<string> {
  const taken = new Set([
    ...bundledTemplates().map((t) => t.key),
    ...(await withReadSnapshot((tx) => rows<{ key: string }>(tx, sql`
      SELECT key FROM workspace_template WHERE workspace_id = ${ws}
      UNION SELECT namespace FROM template_install WHERE workspace_id = ${ws}
      UNION SELECT template FROM template_install WHERE workspace_id = ${ws}`))).map((r) => r.key),
  ]);
  const base = (name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[^a-z]+/, "") || "template").slice(0, 24);
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base.slice(0, 27 - String(n).length)}_${n}`;
  return key;
}

export interface NewWorkspaceTemplate {
  /** Its `template.key` is replaced by a free one. */
  file: unknown;
  fixtures?: Fixtures | null;
  source: TemplateSource;
}

/** Validated as any package is (self-contained, plain keys). */
export async function saveWorkspaceTemplate(actor: Actor, input: NewWorkspaceTemplate): Promise<WorkspaceTemplate> {
  requireCapability(actor, "config.propose");
  if (actor.channel !== "ui") throw new DomainError("forbidden", "Templates are saved in the app.");
  const { meta } = parseTemplateFile(input.file);
  const fixtures = input.fixtures ? FixturesSchema.parse(input.fixtures) as Fixtures : null;
  const ws = actor.principal.workspaceId;
  const key = await freeKey(ws, meta.name);
  const raw = input.file as Record<string, unknown>;
  const file = { ...raw, template: { ...(raw.template as object), key } };
  parseTemplateFile(file);
  const id = newId();
  await withCommandTx((tx) => tx.execute(sql`
    INSERT INTO workspace_template (id, workspace_id, key, name, source, file, fixtures, created_by)
    VALUES (${id}, ${ws}, ${key}, ${meta.name}, ${input.source}, ${JSON.stringify(file)}::jsonb,
            ${fixtures ? JSON.stringify(fixtures) : null}::jsonb, ${actor.principal.id})`));
  return getWorkspaceTemplate(actor, key);
}

/** Its installs keep working. */
export async function archiveWorkspaceTemplate(actor: Actor, id: unknown): Promise<void> {
  requireCapability(actor, "config.propose");
  if (!isUuid(id)) throw notFound("template");
  const r = await withReadSnapshot((tx) => one<{ created_by: Id }>(tx, sql`
    SELECT created_by FROM workspace_template WHERE id = ${id} AND workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL`));
  if (!r) throw notFound("template");
  if (r.created_by !== actor.principal.id && !capabilitiesOf(actor).has("config.approve")) throw new DomainError("forbidden", "Only whoever made this template, or a manager, can remove it.");
  await withCommandTx((tx) => tx.execute(sql`UPDATE workspace_template SET archived_at = now() WHERE id = ${id}`));
}

export const PACKAGE_FORMAT = "sechura.template.v1";

/** The `$` tokens are templates/sample.ts's. */
const FixturesSchema = z.object({
  people: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), z.object({ name: z.string().trim().min(1).max(200), team: z.string().max(64).optional() }).strict()),
  records: z.array(z.object({
    ref: z.string().min(1).max(64), board: z.string().min(1).max(64), title: z.string().trim().min(1).max(500),
    parent: z.string().max(64).optional(), values: z.record(z.string(), z.unknown()).optional(),
  }).strict()).max(500),
  comments: z.array(z.object({ record: z.string().min(1).max(64), body: z.string().trim().min(1).max(5000) }).strict()).max(500).optional(),
}).strict();

export function packageJson(file: unknown, fixtures: Fixtures | null): string {
  return `${JSON.stringify({ format: PACKAGE_FORMAT, template: file, ...(fixtures ? { sample: fixtures } : {}) }, null, 2)}\n`;
}

/** The package this install downloads, or a bare template.json. */
export function readPackage(input: unknown): { file: unknown; fixtures: Fixtures | null } {
  const o = input && typeof input === "object" ? input as Record<string, unknown> : null;
  if (!o) throw new DomainError("validation", "That file isn't a template.");
  if (o.format === PACKAGE_FORMAT) {
    parseTemplateFile(o.template);
    return { file: o.template, fixtures: o.sample ? FixturesSchema.parse(o.sample) as Fixtures : null };
  }
  parseTemplateFile(o);
  return { file: o, fixtures: null };
}
