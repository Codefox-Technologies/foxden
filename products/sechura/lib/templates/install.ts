import { sql } from "drizzle-orm";
import { isSystem, loadSystemPrincipal, systemActor, type Actor } from "@/lib/access/actor";
import { requireCapability, requireUiApproval } from "@/lib/access/capabilities";
import { MAX_OPERATIONS, type ConfigOp } from "@/lib/changesets/ops";
import { getProposal, proposeInstall, type ProposalView } from "@/lib/changesets/proposals";
import { threeWay } from "@/lib/config/diff";
import { readWorkspaceFile } from "@/lib/config/export";
import { flatten } from "@/lib/config/flat";
import { orderPlanned, planUnits } from "@/lib/config/plan";
import { applyMapping, principalUses, resolvePrincipals, toIds, type PrincipalMapping } from "@/lib/config/principals";
import type { CoreFile, TemplateMetaT } from "@/lib/config/sections/core";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import type { FieldDef, Id } from "@/lib/core/types";
import { one, rows, toDate, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { newId, isUuid } from "@/lib/ids";
import { advanceNoop, baseFlats, emptyBase, storedChange, type StoredBase } from "./base";
import { namespaceFile, parseTemplateFile, localiseMoney } from "./package";
import { withInstallLock } from "./lock";
import { classifyUnit, holdDependents, partition, type ClassifiedUnit } from "./partition";

/**
 * A template is a starting point: nothing merges a later version back. An install owns its entities under
 * `tpl.<namespace>.<key>`. Additive-safe, non-conflicting changes apply as the System; everything else is
 * one change set for people; what no operation can make is reported.
 * All of it is one transaction, teams included: a refusal leaves nothing. Installing is a manager's, in
 * the app with a recent sign-in (or the System, provisioning).
 */

export interface InstallView {
  id: Id; template: string; namespace: string; version: string; autoApply: boolean;
  installedBy: string; detachedAt: Date | null; createdAt: Date; updatedAt: Date;
  ledger: { pending: number; applied: number; rejected: number; unsupported: number };
  openProposals: Id[];
  /** Role key to team key: the form for another copy starts from it. */
  principalMap: Record<string, string>;
}

export interface InstallReport {
  install: InstallView;
  /** Additive-safe, non-conflicting, auto-apply on. */
  applied: Array<{ proposalId: Id; revision: number; changes: string[] }>;
  /** Several only when it is longer than one change set holds. */
  proposals: ProposalView[];
  proposed: string[];
  /** The base took them. */
  unchanged: number;
  /** And not changed by the template since: not proposed again. */
  rejectedBefore: string[];
  /** Kept in the ledger. */
  unsupported: Array<{ change: string; reason: string }>;
  warnings: string[];
}

export interface TemplateInput {
  file: unknown;
  /** As a function it may make the teams it names, which a refused install does not leave behind. */
  principalMap?: PrincipalMapping | ((tx: Tx) => Promise<PrincipalMapping>);
  /** Default: the installer. */
  owner?: string;
}

function requireInstaller(actor: Actor): void {
  if (isSystem(actor)) return;
  requireUiApproval(actor);
}

interface InstallRow {
  id: Id; workspace_id: Id; template: string; namespace: string; version: string; base: StoredBase; auto_apply: boolean;
  installed_by: Id; installer: string; detached_at: unknown; created_at: unknown; updated_at: unknown;
}

async function loadInstall(tx: Tx, ws: Id, id: unknown, lock = false): Promise<InstallRow> {
  if (!isUuid(id)) throw notFound("template install");
  const r = await one<InstallRow>(tx, sql`
    SELECT i.*, COALESCE(p.email, p.key, p.name) AS installer FROM template_install i JOIN principal p ON p.id = i.installed_by
    WHERE i.id = ${id} AND i.workspace_id = ${ws} ${lock ? sql`FOR UPDATE OF i` : sql``}`);
  if (!r) throw notFound("template install");
  return r;
}

async function viewOf(tx: Tx, r: InstallRow): Promise<InstallView> {
  const counts = await rows<{ state: string; n: number }>(tx, sql`
    SELECT state, count(*)::int AS n FROM template_install_change WHERE install_id = ${r.id} GROUP BY state`);
  const n = (s: string) => counts.find((c) => c.state === s)?.n ?? 0;
  const open = await rows<{ id: Id }>(tx, sql`
    SELECT DISTINCT p.id FROM template_install_change c JOIN config_proposal p ON p.id = c.proposal_id AND p.status = 'open'
    WHERE c.install_id = ${r.id} AND c.state = 'pending' ORDER BY p.id`);
  return {
    id: r.id, template: r.template, namespace: r.namespace, version: r.version, autoApply: r.auto_apply, installedBy: r.installer,
    detachedAt: toDate(r.detached_at), createdAt: toDate(r.created_at)!, updatedAt: toDate(r.updated_at)!,
    ledger: { pending: n("pending"), applied: n("applied"), rejected: n("rejected"), unsupported: n("unsupported") },
    openProposals: open.map((o) => o.id),
    principalMap: r.base.principalMap ?? {},
  };
}

/** By index, if it says. */
function failingIndex(e: unknown): number | null {
  if (!isDomainError(e) || e.code !== "validation") return null;
  if (typeof e.details?.opIndex === "number") return e.details.opIndex;
  const issues = (e.details?.issues ?? []) as Array<{ path?: unknown[] }>;
  const hit = issues.find((i) => i.path?.[0] === "operations" && typeof i.path[1] === "number");
  return hit ? (hit.path![1] as number) : null;
}

/** Whole units, up to MAX_OPERATIONS operations, in phase order. */
function nextChunk(units: ClassifiedUnit[]): { units: ClassifiedUnit[]; ordered: Array<{ op: ConfigOp; from: ClassifiedUnit }> } {
  const all = orderPlanned(units);
  const take = new Set<ClassifiedUnit>();
  let count = 0;
  for (const { from } of all) {
    if (take.has(from)) continue;
    if (take.size && count + from.ops.length > MAX_OPERATIONS) break;
    take.add(from);
    count += from.ops.length;
  }
  return { units: [...take], ordered: all.filter((x) => take.has(x.from)) };
}

async function recordPending(tx: Tx, installId: Id, version: string, units: ClassifiedUnit[], proposalId: Id): Promise<void> {
  const changes = units.map((u) => ({ signature: u.unit.signature, change: { ...storedChange(u.unit), ops: u.ops, phases: u.phases } }));
  await tx.execute(sql`
    INSERT INTO template_install_change (install_id, signature, version, change, state, proposal_id)
    SELECT ${installId}::uuid, x.signature, ${version}, x.change, 'pending', ${proposalId}::uuid
    FROM jsonb_to_recordset(${JSON.stringify(changes)}::jsonb) AS x(signature text, change jsonb)`);
}

async function fieldLookup(tx: Tx, ws: Id, units: ClassifiedUnit[] | ReturnType<typeof planUnits>): Promise<(type: string, key: string) => FieldDef | undefined> {
  const keys = new Set(units.flatMap((u) => u.ops.flatMap((op) =>
    op.op === "update_field" || op.op === "convert_field" || op.op === "archive_field" ? [op.objectType] : [])));
  const byType = new Map<string, FieldDef[]>();
  for (const k of keys) {
    const t = await one<{ id: Id }>(tx, sql`SELECT id FROM object_type WHERE workspace_id = ${ws} AND key = ${k}`);
    if (t) byType.set(k, (await loadTypeDefs(tx, t.id)).fields);
  }
  return (type, key) => byType.get(type)?.find((f) => f.key === key);
}

const textOf = (u: ClassifiedUnit) => storedChange(u.unit).text;

async function planInstall(tx: Tx, ws: Id, installId: Id, file: CoreFile, input: TemplateInput, principalMap: PrincipalMapping | undefined) {
  const row = await loadInstall(tx, ws, installId);
  const namespaced = namespaceFile(file, row.namespace);
  const map = await resolvePrincipals(tx, ws, principalUses(namespaced), principalMap);
  const exp = await readWorkspaceFile(tx, ws, { includeArchived: true });
  const current = flatten(exp.file).entities;
  const { template: base, workspace: applied } = baseFlats(row.base);
  const diff = threeWay(base, flatten(applyMapping(namespaced, map)).entities, current, applied);
  const owner = input.owner ?? (await one<{ email: string }>(tx, sql`
    SELECT email FROM principal WHERE id = ${row.installed_by} AND kind = 'member' AND deactivated_at IS NULL AND email IS NOT NULL`))?.email;
  const planned = planUnits(diff.units, { resolve: (op) => toIds(op, map) as ConfigOp, defaultOwner: owner });
  const lookup = await fieldLookup(tx, ws, planned);
  const decided = await rows<{ signature: string }>(tx, sql`
    SELECT signature FROM template_install_change WHERE install_id = ${installId} AND state IN ('rejected', 'unsupported')`);
  const part0 = partition(planned.map((p) => classifyUnit(p, lookup)), { autoApply: row.auto_apply, rejected: new Set(decided.map((d) => d.signature)) });
  // What needs a waiting change waits with it from the start (one pass, not one preview each).
  const held = holdDependents(part0.auto, part0.proposed);
  return { namespace: row.namespace, diff, current, warnings: exp.warnings, part: { ...part0, auto: held.auto, proposed: [...part0.proposed, ...held.held] } };
}

type Made = Omit<InstallReport, "install" | "proposals"> & { installId: Id; waiting: Id[] };

/** In the caller's transaction: it all stands, or the first refusal is thrown, saying which change it was. */
async function installIn(tx: Tx, ws: Id, installId: Id, meta: TemplateMetaT, file: CoreFile, input: TemplateInput, principalMap: PrincipalMapping | undefined): Promise<Made> {
  const { part, namespace, diff, current, warnings } = await planInstall(tx, ws, installId, file, input, principalMap);

  // What the workspace already matches advances the base now; what nothing can make goes in the ledger.
  const base = (await loadInstall(tx, ws, installId)).base;
  for (const n of diff.noops) advanceNoop(base, n, current);
  if (principalMap && Object.keys(principalMap).length) base.principalMap = { ...base.principalMap, ...principalMap };
  await tx.execute(sql`UPDATE template_install SET base = ${JSON.stringify(base)}::jsonb, updated_at = now() WHERE id = ${installId}`);
  for (const u of part.unsupported) {
    await tx.execute(sql`
      INSERT INTO template_install_change (install_id, signature, version, change, state, decided_at)
      VALUES (${installId}, ${u.unit.signature}, ${meta.version}, ${JSON.stringify({ ...storedChange(u.unit), reason: u.unsupported })}::jsonb, 'unsupported', now())`);
  }

  const system = systemActor(await loadSystemPrincipal(tx, ws));
  const made: Made = {
    installId, applied: [], waiting: [], proposed: [], unchanged: diff.noops.length,
    rejectedBefore: part.rejected.map(textOf), unsupported: part.unsupported.map((u) => ({ change: textOf(u), reason: u.unsupported! })), warnings,
  };
  const propose = (at: Tx, chunk: ReturnType<typeof nextChunk>, apply: boolean) => proposeInstall(at, system,
    { operations: chunk.ordered.map((x) => x.op), summary: `${meta.name} ${meta.version}: ${apply ? "additive changes" : "changes to review"}` },
    { namespace, apply, record: (id) => recordPending(at, installId, meta.version, chunk.units, id) });

  // With nobody approving, so fail closed.
  let auto = part.auto;
  const rest = [...part.proposed];
  while (auto.length) {
    const chunk = nextChunk(auto);
    try {
      const p = await tx.transaction((sp) => propose(sp, chunk, true));
      made.applied.push({ proposalId: p.id, revision: p.revision, changes: chunk.units.map(textOf) });
      auto = auto.filter((u) => !chunk.units.includes(u));
    } catch (e) {
      if (!isDomainError(e) || (e.code !== "validation" && e.code !== "review_required")) throw e;
      // A unit that can't stand on its own waits with the rest, and so does what needs it; a refusal that names
      // no operation sends the whole chunk to people.
      const i = failingIndex(e);
      const move = i === null ? chunk.units : [chunk.ordered[i]!.from];
      const left = holdDependents(auto.filter((u) => !move.includes(u)), move);
      auto = left.auto;
      rest.push(...move, ...left.held);
    }
  }

  // One change set: a second could not see what the first makes until it is approved.
  const waits = rest.reduce((n, u) => n + u.ops.length, 0);
  if (waits > MAX_OPERATIONS) throw new DomainError("validation", `Nothing was installed. This template has ${waits} changes that need approval, and at most ${MAX_OPERATIONS} can be approved together.`);
  if (rest.length) {
    const chunk = nextChunk(rest);
    try {
      made.waiting.push((await propose(tx, chunk, false)).id);
    } catch (e) {
      const i = failingIndex(e);
      if (!isDomainError(e) || i === null) throw e;
      throw new DomainError(e.code, `Nothing was installed. ${textOf(chunk.ordered[i]!.from)}: ${e.message}`.replaceAll(`tpl.${namespace}.`, ""), { ...e.details });
    }
    made.proposed.push(...chunk.units.map(textOf));
  }
  return made;
}

/** Unless the template keeps its own. */
async function parseForWorkspace(actor: Actor, raw: unknown) {
  const { meta, file } = parseTemplateFile(raw);
  const currency = await withReadSnapshot(async (tx) => (await one<{ currency: string }>(tx, sql`SELECT currency FROM workspace WHERE id = ${actor.principal.workspaceId}`))?.currency ?? "GBP");
  return { meta, file: localiseMoney(file, meta, currency) };
}

/** Under a fresh namespace; `replace` is the install another copy takes over from. */
export async function installTemplate(actor: Actor, input: TemplateInput, replace?: Id): Promise<InstallReport> {
  requireInstaller(actor);
  return replace ? withInstallLock(replace, () => installCopy(actor, input, replace)) : installCopy(actor, input);
}

async function installCopy(actor: Actor, input: TemplateInput, replace?: Id): Promise<InstallReport> {
  const { meta, file } = await parseForWorkspace(actor, input.file);
  const ws = actor.principal.workspaceId;
  const reserve = async (tx: Tx, id: Id): Promise<PrincipalMapping | undefined> => {
    const live = await one<{ id: Id }>(tx, sql`SELECT id FROM template_install WHERE workspace_id = ${ws} AND template = ${meta.key} AND detached_at IS NULL`);
    if (replace && live?.id !== replace) throw new DomainError("validation", "That install has changed. Open the gallery again.");
    if (replace && (await viewOf(tx, await loadInstall(tx, ws, replace, true))).openProposals.length)
      throw new DomainError("validation", "Approve or decline the waiting changes first.", { code: "waiting" });
    if (live && !replace) throw new DomainError("validation", `"${meta.name}" is installed already: open the gallery again to add another copy.`, { code: "already_installed", installId: live.id });
    // A detached install keeps its namespace, and nothing new takes its keys.
    const taken = new Set((await rows<{ namespace: string }>(tx, sql`SELECT namespace FROM template_install WHERE workspace_id = ${ws}`)).map((r) => r.namespace));
    let namespace = meta.key;
    for (let n = 2; taken.has(namespace); n++) namespace = `${meta.key.slice(0, 27)}_${n}`;
    // Unmapped people block it before anything is written.
    const principalMap = typeof input.principalMap === "function" ? await input.principalMap(tx) : input.principalMap;
    await resolvePrincipals(tx, ws, principalUses(file), principalMap);
    // Reserve a repeat's namespace detached. Only a successful install takes over the single live slot, so a
    // failed copy never freezes the original.
    await tx.execute(sql`
      INSERT INTO template_install (id, workspace_id, template, namespace, version, base, installed_by, detached_at, detached_by)
      VALUES (${id}, ${ws}, ${meta.key}, ${namespace}, ${meta.version}, ${JSON.stringify(emptyBase())}::jsonb, ${actor.principal.id},
        ${replace ? sql`now()` : sql`NULL`}, ${replace ? actor.principal.id : null})`);
    return principalMap;
  };
  const { installId, waiting, ...made } = await withCommandTx(async (tx) => {
    const id = newId();
    const out = await installIn(tx, ws, id, meta, file, input, await reserve(tx, id));
    if (replace) {
      await tx.execute(sql`UPDATE template_install SET detached_at = now(), detached_by = ${actor.principal.id}, updated_at = now() WHERE id = ${replace}`);
      await tx.execute(sql`UPDATE template_install SET detached_at = NULL, detached_by = NULL WHERE id = ${id}`);
    }
    return out;
  });
  const system = await withReadSnapshot(async (tx) => systemActor(await loadSystemPrincipal(tx, ws)));
  const proposals: ProposalView[] = [];
  for (const id of waiting) proposals.push(await getProposal(system, id));
  return { ...made, proposals, install: await withReadSnapshot(async (tx) => viewOf(tx, await loadInstall(tx, ws, installId))) };
}

/** Needs `config.propose`. */
export async function listTemplateInstalls(actor: Actor): Promise<InstallView[]> {
  requireCapability(actor, "config.propose");
  return withReadSnapshot(async (tx) => {
    const ids = await rows<{ id: Id }>(tx, sql`SELECT id FROM template_install WHERE workspace_id = ${actor.principal.workspaceId} ORDER BY template, created_at`);
    const out: InstallView[] = [];
    for (const { id } of ids) out.push(await viewOf(tx, await loadInstall(tx, actor.principal.workspaceId, id)));
    return out;
  });
}
