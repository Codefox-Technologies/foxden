import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { requireUiApproval } from "@/lib/access/capabilities";
import { DomainError, notFound } from "@/lib/core/errors";
import { listRecords } from "@/lib/core/query/list";
import type { Id } from "@/lib/core/types";
import { one, rows, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { createTeamAsAdmin } from "@/lib/teams/service";
import { installTemplate, listTemplateInstalls, type InstallView } from "@/lib/templates/install";
import { namespacedKey } from "@/lib/config/keys";
import { getWorkspaceTemplate, listWorkspaceTemplates, type WorkspaceTemplate } from "@/lib/templates/workspace-templates";
import { templatePreview, type TemplatePreview } from "@/lib/templates/preview";
import type { TemplateLook } from "@/lib/templates/look";
import { parseTemplateFile } from "@/lib/templates/package";
import type { Fixtures } from "./sample";
import { bundledTemplate, bundledTemplates, roleLabel, type TemplateCounts } from "./catalog";
import { GUIDES } from "./guides";
import { NEW_TEAM } from "./new-team";
import { loadSampleData, type SampleResult } from "./sample";

/**
 * A template installs as any install does (a manager, in the app, with a recent sign-in): the additive part
 * applies at once, the rest waits in Settings, Changes, for approval. Sample records can be added once nothing
 * waits and its boards are still empty.
 */

async function boardsEmpty(actor: Actor, namespace: string): Promise<boolean> {
  return withReadSnapshot(async (tx) => {
    const boards = await rows<{ id: Id }>(tx, sql`
      SELECT id FROM board WHERE workspace_id = ${actor.principal.workspaceId} AND key LIKE ${`tpl.${namespace}.%`} AND archived_at IS NULL`);
    for (const b of boards) if ((await listRecords(tx, actor, { boardIds: [b.id], limit: 1 })).rows.length) return false;
    return true;
  });
}

export async function addSampleRecords(actor: Actor, installId: Id): Promise<SampleResult & { template: string }> {
  requireUiApproval(actor);
  const install = (await listTemplateInstalls(actor)).find((i) => i.id === installId && !i.detachedAt);
  const t = install && bundledTemplate(install.template);
  if (!install || !t) throw notFound("template install");
  if (install.openProposals.length) throw new DomainError("validation", "Approve its waiting changes in Settings, Changes, first: the sample records need them.");
  if (!(await boardsEmpty(actor, install.namespace))) throw new DomainError("validation", "Its boards already hold records: sample records go only into an empty template.");
  const r = await loadSampleData(actor, { namespace: install.namespace, fixtures: t.fixtures });
  return { ...r, template: t.name };
}

export { NEW_TEAM };

interface Usable { key: string; name: string; file: unknown; fixtures: Fixtures | null; teams: string[]; deep: boolean }

async function usable(actor: Actor, key: string): Promise<Usable> {
  const t = bundledTemplate(key);
  if (t) return { key: t.key, name: t.name, file: t.file, fixtures: t.fixtures, teams: t.teams, deep: t.deep };
  const w = await getWorkspaceTemplate(actor, key);
  return { key: w.key, name: w.name, file: w.file, fixtures: w.fixtures, teams: w.teams, deep: false };
}

export interface UseInput {
  key: string;
  /** Its teams mapped onto this workspace's, by key (NEW_TEAM makes one named for the role). */
  teams?: Record<string, string>;
  /** Load its sample records as it installs (a library or workspace template; a business package's wait for approval). */
  samples?: boolean;
  /** It is in use already: keep that copy as this workspace's own (detached) and install a fresh one. */
  again?: boolean;
}

export interface UseResult {
  install: InstallView;
  board: string | null;
  /** Change sets waiting for people (the automations, and whatever needs them). */
  waiting: Id[];
  samples: number;
  /** Why no sample records were added, when asked for and not added. */
  sampleNote: string | null;
}

/**
 * Everything an install makes is new, under `tpl.<key>.…`; it never touches an existing board. Sample records
 * load before the automations are approved, so none of those fire on them; a business package's wait until its
 * changes are approved. In use already, it is refused with `in_use` unless `again`: then the live copy is
 * detached and a fresh one installed under the next free namespace, but not while that copy still has changes
 * waiting, which detaching would withdraw.
 */
export async function startFromTemplate(actor: Actor, input: UseInput): Promise<UseResult> {
  requireUiApproval(actor);
  const t = await usable(actor, input.key);
  const live = (await listTemplateInstalls(actor)).find((i) => i.template === t.key && !i.detachedAt);
  if (live && !input.again) {
    throw new DomainError("validation", `"${t.name}" is in use already.`, { code: "in_use", installId: live.id, board: firstBoard(t.file, live.namespace) });
  }
  if (live) {
    if (live.openProposals.length) throw new DomainError("validation", `Approve or decline what "${t.name}" still has waiting in Settings, Changes, first: using it again would withdraw it.`, { code: "waiting" });
  }
  const chosen = Object.fromEntries(Object.entries(input.teams ?? {}).filter(([from, to]) => t.teams.includes(from) && to.trim()));
  const report = await installTemplate(actor, { file: t.file, principalMap: (tx) => newTeamsFor(tx, actor, t.teams, chosen) }, live?.id);
  const ns = report.install.namespace;
  const board = firstBoard(t.file, ns);
  const exists = board ? await boardExists(actor, board) : false;

  let samples = 0, sampleNote: string | null = null;
  if (input.samples && t.fixtures?.records.length) {
    if (t.deep) sampleNote = "Sample records can be added once its waiting changes are approved in Settings, Changes: open the template again.";
    else if (!(await allBoardsExist(actor, t.file, ns))) sampleNote = "Some of its boards wait for approval, so its sample records weren't added.";
    else samples = (await loadSampleData(actor, { namespace: ns, fixtures: t.fixtures })).records;
  }
  return { install: report.install, board: exists ? board : null, waiting: report.proposals.map((p) => p.id), samples, sampleNote };
}

function firstBoard(file: unknown, namespace: string): string | null {
  const b = parseTemplateFile(file).file.boards?.[0];
  return b ? namespacedKey(namespace, b.key) : null;
}

async function boardExists(actor: Actor, key: string): Promise<boolean> {
  return !!(await withReadSnapshot((tx) => one(tx, sql`SELECT 1 FROM board WHERE workspace_id = ${actor.principal.workspaceId} AND key = ${key} AND archived_at IS NULL`)));
}

async function allBoardsExist(actor: Actor, file: unknown, namespace: string): Promise<boolean> {
  for (const b of parseTemplateFile(file).file.boards ?? []) if (!(await boardExists(actor, namespacedKey(namespace, b.key)))) return false;
  return true;
}

async function newTeamsFor(tx: Tx, actor: Actor, roles: string[], chosen: Record<string, string>): Promise<Record<string, string>> {
  const out = { ...chosen };
  for (const [role, v] of Object.entries(chosen)) {
    if (v !== NEW_TEAM || !roles.includes(role)) continue;
    const id = await createTeamAsAdmin(tx, actor, { name: roleLabel(role) });
    out[role] = (await one<{ key: string }>(tx, sql`SELECT key FROM team WHERE id = ${id}`))!.key;
  }
  return out;
}

export async function workspaceTeams(actor: Actor): Promise<Array<{ key: string; name: string }>> {
  return withReadSnapshot((tx) => rows<{ key: string; name: string }>(tx, sql`
    SELECT key, name FROM team WHERE workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL ORDER BY lower(name), key`));
}

export interface GalleryCard {
  key: string; name: string; summary: string; description: string; look: TemplateLook;
  counts: TemplateCounts;
  /** A Starter (library), a Solution (`package`), or one of this workspace's own. */
  kind: "library" | "package" | "workspace";
  tier: "solution" | "starter" | "workspace";
  guide: string[] | null;
  roles: Array<{ key: string; label: string }>;
  /** In use: its board to open, whether anything of it still waits for approval, and its install when its boards are empty and take samples now. */
  inUse: { board: string | null; waiting: boolean; samplesFor: Id | null } | null;
  preview: TemplatePreview;
  /** A workspace template's own: who made it, its id, whether the reader may remove it. */
  own: { id: Id; source: string; by: string; mayArchive: boolean } | null;
}

const FEATURED = ["tracker", "helpdesk", "hiring", "roadmap", "sprints", "onboarding", "events", "okrs", "budget", "starters", "inventory", "vendors"];
const SOLUTION_ORDER = ["projects", "desk", "orders", "service", "requests", "recruiting", "procurement"];

export async function galleryCards(actor: Actor): Promise<GalleryCard[]> {
  const [installs, mine] = await Promise.all([
    listTemplateInstalls(actor).catch(() => [] as InstallView[]),
    listWorkspaceTemplates(actor).catch(() => [] as WorkspaceTemplate[]),
  ]);
  const inUse = async (key: string, file: unknown) => {
    const live = installs.find((i) => i.template === key && !i.detachedAt);
    if (!live) return null;
    const board = firstBoard(file, live.namespace);
    const waiting = live.openProposals.length > 0;
    const samples = !waiting && bundledTemplate(key)?.fixtures.records.length && (await boardsEmpty(actor, live.namespace));
    return { board: board && (await boardExists(actor, board)) ? board : null, waiting, samplesFor: samples ? live.id : null };
  };
  const cards: GalleryCard[] = [];
  for (const w of mine) {
    cards.push({
      key: w.key, name: w.name, summary: w.summary, description: w.description, look: w.look, counts: w.counts, kind: "workspace", tier: "workspace", guide: null,
      roles: w.teams.map((k) => ({ key: k, label: roleLabel(k) })), inUse: await inUse(w.key, w.file),
      preview: templatePreview(w.file, w.fixtures), own: { id: w.id, source: w.source, by: w.createdBy.name, mayArchive: w.mayArchive },
    });
  }
  const rank = (list: string[], k: string) => (list.includes(k) ? list.indexOf(k) : list.length);
  const order = (t: { key: string; tier: string }) => (t.tier === "solution" ? rank(SOLUTION_ORDER, t.key) : 100 + rank(FEATURED, t.key));
  for (const t of [...bundledTemplates()].sort((a, b) => order(a) - order(b))) {
    cards.push({
      key: t.key, name: t.name, summary: t.summary, description: t.description, look: t.look, counts: t.counts, kind: t.deep ? "package" : "library",
      tier: t.tier, guide: t.tier === "solution" ? GUIDES[t.key] ?? null : null,
      roles: t.teams.map((k) => ({ key: k, label: roleLabel(k) })), inUse: await inUse(t.key, t.file),
      preview: templatePreview(t.file, t.fixtures), own: null,
    });
  }
  return cards;
}
