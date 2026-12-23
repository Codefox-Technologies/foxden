import { ftypeOf } from "@/lib/core/computed/define";
import type { BuilderKind, CatalogueType } from "@/lib/ui/computed-builder";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { applyProposal, approveProposal, describeConfiguration, getProposal, historyOps, proposeChanges, visibleRevision, withdrawProposal, aiRecomputeText, type ProposalView } from "@/lib/changesets/proposals";
import { diffModels, loadModel, typeLabels, type Change, type ConfigModel } from "@/lib/changesets/model";
import { rollbackOps, undoFromHistory } from "@/lib/changesets/rollback";
import type { ConversionReport } from "@/lib/changesets/conversion/convert";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import type { FieldDef, Id } from "@/lib/core/types";
import { one, rows, withReadSnapshot, type Tx } from "@/lib/db/tx";
import type { ConfigOp } from "@/lib/changesets/ops";
import { loadTypeDefs } from "@/lib/core/defs";
import { listViews } from "@/lib/core/views/commands";
import { groupCounts } from "@/lib/core/query/list";
import type { BoardRow } from "@/lib/core/types";
import { defaultViews, resolveBoard } from "./board-data";
import { checkPortalFields, PORTAL_UNSEEN, redactUnseen } from "./portal-settings";
import { toUiError, type UiState } from "./run";
import { loadAccessScope } from "@/lib/access/boards";
import { boardClientText } from "@/lib/clients/board-client";
import { keepUnseen, type CardLayout } from "@/lib/core/card/layout";

/**
 * Every in-place edit is ONE change set through the ordinary path: applied at once when the person holds
 * every authority it needs, else a proposal; agents and API keys never approve. A type change over many
 * records, or one that would lose or clear values, comes back for a confirm that approves exactly that
 * proposal (bound to its hash).
 * Nothing here decides who may do what: it only refuses operations that aren't about THIS board.
 */

/**
 * The type gate costs about 0.045 ms a record plus 150 ms, so 1,000 records hold writers for about 0.2 s.
 * A conversion that loses detail or clears values is confirmed whatever its size.
 */
export const INSTANT_CONVERSION_MAX = 1_000;

export interface ConversionImpact {
  field: string; from: string; to: string;
  records: number; converted: number; unchanged: number; lossy: number; failed: number;
  expectedBlockingMs: number;
  /** From those the proposer can read. */
  examples: Array<{ displayId: string; before: unknown; after: unknown; reason: string | null; kind: "lossy" | "failed" }>;
}

export type InPlaceResult =
  | { status: "applied"; revision: number; summary: string; /** What setting a board's client left, gave or hid of its records, in words. */ records?: string[] }
  | { status: "proposed"; proposalId: Id; needs: string; /** When the owner would otherwise apply it. */ why?: string }
  | { status: "confirm"; proposalId: Id; version: number; hash: string; conversions: ConversionImpact[]; expectedBlockingMs: number; requiresMaintenanceWindow: boolean;
      /** And the daily limit that bounds them. */
      aiRecompute?: { values: number; dailyCap: number; text: string } };

type RawOp = Record<string, unknown> & { op?: unknown };

/** And what each must name to be about this board. */
const TYPE_OPS = new Set(["create_field", "update_field", "archive_field", "restore_field", "convert_field", "create_stage", "update_stage", "archive_stage", "restore_stage",
  "create_field_rule"]);
/** By key; checked against the rule's own type (`checkRuleScope`). */
const RULE_OPS = new Set(["update_access_rule", "archive_access_rule", "restore_access_rule"]);
const VIEW_OPS = new Set(["create_view", "update_view", "archive_view", "restore_view"]);
const BOARD_OPS = new Set(["update_board", "archive_board", "set_board_member", "remove_board_member",
  "set_board_portal",
  "set_board_client"]);

function outOfScope(i: number): DomainError {
  return new DomainError("validation", "That change isn't about this board.", { issues: [{ path: ["operations", i], code: "out_of_scope", message: "That change isn't about this board." }] });
}

/** Every op must change this board, its views, or its own type's columns and labels. */
export function checkScope(ops: RawOp[], board: { key: string }, typeKey: string): void {
  ops.forEach((o, i) => {
    const kind = typeof o.op === "string" ? o.op : "";
    if (TYPE_OPS.has(kind) ? o.objectType !== typeKey
      : kind === "update_object_type" ? o.key !== typeKey
      : VIEW_OPS.has(kind) ? o.board !== board.key
      : BOARD_OPS.has(kind) ? (kind === "update_board" || kind === "archive_board" ? o.key : o.board) !== board.key
      : RULE_OPS.has(kind) ? typeof o.key !== "string"
      : true) throw outOfScope(i);
  });
}

/**
 * The fields a field rule hides from the sender are put back where the stored layout has them: they never
 * saw those, so they can't have meant to move or drop them.
 */
async function keepUnseenCard(tx: Tx, actor: Actor, board: BoardRow, o: RawOp): Promise<void> {
  const set = o.set as Record<string, unknown> | undefined;
  if (!set || typeof set !== "object" || !set.card || typeof set.card !== "object") return;
  const scope = await loadAccessScope(tx, actor);
  if (!scope.rules.hidden.size) return;
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const stored = (await one<{ card: CardLayout | null }>(tx, sql`SELECT card FROM board WHERE id = ${board.id}`))?.card ?? null;
  set.card = keepUnseen(stored, set.card as CardLayout, new Set(defs.fields.filter((f) => !scope.rules.hidden.has(f.id)).map((f) => f.key)));
}

/** It must be a FIELD rule on this board's own type. */
async function checkRuleScope(tx: Tx, ops: RawOp[], workspaceId: Id, typeId: Id): Promise<void> {
  for (const [i, o] of ops.entries()) {
    if (!RULE_OPS.has(typeof o.op === "string" ? o.op : "")) continue;
    const r = await one<{ kind: string; object_type_id: Id }>(tx, sql`SELECT kind, object_type_id FROM access_rule WHERE workspace_id = ${workspaceId} AND key = ${o.key as string}`);
    if (!r || r.kind !== "field" || r.object_type_id !== typeId) throw outOfScope(i);
  }
}

const needsOf = (p: ProposalView) => p.authorities.filter((a) => !a.satisfied).map((a) => a.label).join(", ") || "approval";
export const proposedOf = (p: ProposalView): InPlaceResult => {
  const why = p.review.ops.find((o) => o.adminBecause)?.adminBecause;
  return { status: "proposed", proposalId: p.id, needs: needsOf(p), ...(why ? { why } : {}) };
};

function impactOf(r: ConversionReport): ConversionImpact {
  return {
    field: r.field, from: r.from, to: r.to, records: r.records, converted: r.converted, unchanged: r.unchanged, lossy: r.lossy, failed: r.failed,
    expectedBlockingMs: r.expectedBlockingMs,
    examples: [...r.examples.failed.slice(0, 3).map((e) => ({ ...e, kind: "failed" as const })), ...r.examples.lossy.slice(0, 3).map((e) => ({ ...e, kind: "lossy" as const }))]
      .map(({ displayId, before, after, reason, kind }) => ({ displayId, before, after, reason, kind })),
  };
}

/**
 * A conversion that is big, loses detail, clears values or needs a window; and any change that makes AI
 * columns compute again (it spends model calls).
 */
export function needsConfirm(p: ProposalView): boolean {
  return p.review.requiresMaintenanceWindow || !!p.review.aiRecompute
    || p.review.conversions.some((c) => c.report.records > INSTANT_CONVERSION_MAX || c.report.lossy > 0 || c.report.failed > 0);
}

const confirmOf = (p: ProposalView): InPlaceResult => ({
  status: "confirm", proposalId: p.id, version: p.version, hash: p.hash,
  conversions: p.review.conversions.map((c) => impactOf(c.report)),
  expectedBlockingMs: p.review.expectedBlockingMs, requiresMaintenanceWindow: p.review.requiresMaintenanceWindow,
  ...(p.review.aiRecompute ? { aiRecompute: { ...p.review.aiRecompute, text: aiRecomputeText(p.review.aiRecompute) } } : {}),
});

/** Names what's in the way where the change set said. */
export function friendly(e: unknown): UiState<never> {
  if (isDomainError(e) && e.code === "validation") {
    const issues = (e.details?.issues as Array<{ code: string; message: string }> | undefined) ?? [];
    const runs = issues.find((i) => i.code === "dependent_runs");
    if (runs) {
      const m = /automation "([^"]+)"/.exec(runs.message);
      return {
        error: `Automation${m ? ` “${m[1]}”` : ""} has runs in progress that use this, so it can't change yet. Let them finish, or cancel them from the automation's runs.`,
        code: "validation", details: { reason: "in_use", automation: m?.[1] ?? null },
      };
    }
    if (issues.length) return { error: issues.map((i) => i.message).join(" "), code: "validation", details: { reason: issues[0]!.code } };
  }
  return toUiError(e);
}

export async function applyMine(actor: Actor, p: ProposalView, window?: number): Promise<InPlaceResult> {
  const approved = await approveProposal(actor, { proposalId: p.id, version: p.version, hash: p.hash });
  if (!approved.youCan.apply) return proposedOf(approved);
  const r = await applyProposal(actor, { proposalId: p.id, version: p.version }, window !== undefined ? { maintenanceWindow: { acknowledgedBlockingMs: window } } : {});
  return { status: "applied", revision: r.revision, summary: p.summary ?? "Board changed", ...(r.boardClients.length ? { records: r.boardClients.flatMap(boardClientText) } : {}) };
}

/** A risky conversion comes back as `confirm`. */
export async function configureInPlace(actor: Actor, input: { board: string; operations: unknown[]; summary?: string; view?: { key: string; patch: Record<string, unknown> } }): Promise<UiState<InPlaceResult>> {
  // So a portal refusal never says one.
  let unseen: string[] = [];
  try {
    if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
    if (!input.operations.every((o) => o && typeof o === "object" && !Array.isArray(o))) throw new DomainError("validation", "Nothing to change.");
    const operations = await withReadSnapshot(async (tx) => {
      const { board } = await resolveBoard(tx, actor, input.board);
      const t = await one<{ key: string }>(tx, sql`SELECT key FROM object_type WHERE id = ${board.objectTypeId}`);
      checkScope(input.operations as RawOp[], board, t!.key);
      await checkRuleScope(tx, input.operations as RawOp[], actor.principal.workspaceId, board.objectTypeId);
      for (const o of input.operations as RawOp[]) if (o.op === "set_board_portal") ({ unseen } = await checkPortalFields(tx, actor, board, o));
      // Those stay where they are.
      for (const o of input.operations as RawOp[]) if (o.op === "update_board") await keepUnseenCard(tx, actor, board, o);
      // Options come from the values this person can read on this board, when the edit names none: groupCounts,
      // so the access predicate applies.
      for (const o of input.operations as RawOp[]) {
        const opts = o.options as { choices?: unknown[] } | undefined;
        if (o.op !== "convert_field" || o.toType !== "select" || (opts?.choices?.length ?? 0) > 0) continue;
        const defs = await loadTypeDefs(tx, board.objectTypeId);
        const f = defs.fields.find((x) => x.key === o.key);
        if (!f || !["text", "email", "phone", "url"].includes(f.type) || !f.columnName) continue;
        // Values differing only in case are one option, spelt the commonest way.
        const groups = (await groupCounts(tx, actor, { boardIds: [board.id] }, { field: f.key })).sort((a, b) => b.count - a.count);
        const byLower = new Map<string, string>();
        for (const g of groups) {
          const v = typeof g.key === "string" ? g.key.trim().slice(0, 200) : "";
          if (v && !byLower.has(v.toLowerCase())) byLower.set(v.toLowerCase(), v);
        }
        const labels = [...byLower.values()].slice(0, 100);
        o.options = { ...(opts ?? {}), choices: (labels.length ? labels : ["Option 1"]).map((label) => ({ label })) };
      }
      // The view half is composed here, on this board only.
      return [...input.operations, ...(input.view ? await viewPatchOps(tx, actor, board.key, input.view.key, input.view.patch) : [])];
    });
    if (!operations.length) throw new DomainError("validation", "Nothing to change.");
    const p = await proposeChanges(actor, { summary: input.summary?.slice(0, 2000), operations });
    if (!p.youCan.approve) return { ok: true, data: proposedOf(p) };
    if (needsConfirm(p)) return { ok: true, data: confirmOf(p) };
    return { ok: true, data: await applyMine(actor, p) };
  } catch (e) {
    const out = friendly(e);
    // This editor submits a fresh change on Save. Only the proposal review screen offers a rebase.
    if (out.code === "stale_proposal") return { ...out, error: "The workspace changed before your edit was saved. Check your changes and try again." };
    return unseen.length && out.error ? { ...out, error: redactUnseen(out.error, unseen) } : out;
  }
}

/** Approves exactly the proposal that was shown (its hash), then applies. */
export async function confirmInPlace(actor: Actor, input: { proposalId: Id; version: number; hash: string; acknowledgedBlockingMs?: number }): Promise<UiState<InPlaceResult>> {
  try {
    if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
    const p = await getProposal(actor, input.proposalId);
    // Anyone else reviews it in Settings, Changes.
    if (p.proposer.id !== actor.principal.id || p.version !== input.version || p.hash !== input.hash) throw notFound("proposal");
    return { ok: true, data: await applyMine(actor, p, p.review.requiresMaintenanceWindow ? input.acknowledgedBlockingMs : undefined) };
  } catch (e) {
    return friendly(e);
  }
}

/** The proposal is withdrawn and nothing changes. */
export async function discardInPlace(actor: Actor, input: { proposalId: Id }): Promise<UiState<null>> {
  try {
    const p = await getProposal(actor, input.proposalId);
    if (p.proposer.id !== actor.principal.id) throw notFound("proposal");
    await withdrawProposal(actor, input);
    return { ok: true, data: null };
  } catch (e) {
    return friendly(e);
  }
}

/** Children excluded, for "has it changed since?". */
function stateOf(m: ConfigModel, c: Change): string {
  // Snapshots from before migration 0030 have no description: null on both sides.
  const pick = (o: object | undefined, drop: string[]) => (o
    ? JSON.stringify(Object.entries({ ...o, description: (o as { description?: unknown }).description ?? null, ...(c.entity === "board" ? { card: (o as { card?: unknown }).card ?? null } : {}) })
      .filter(([k]) => !drop.includes(k)).sort(([a], [b]) => a.localeCompare(b)))
    : "absent");
  switch (c.entity) {
    case "object_type": return pick(m.types.find((t) => t.id === c.id), ["fields"]);
    case "field": return pick(m.types.flatMap((t) => t.fields).find((f) => f.id === c.id), ["stages"]);
    case "stage": return pick(m.types.flatMap((t) => t.fields).flatMap((f) => f.stages ?? []).find((s) => s.id === c.id), []);
    case "board": return pick(m.boards.find((b) => b.id === c.id), ["members"]);
    case "member": {
      const b = m.boards.find((x) => x.key === c.path.split("/")[0]);
      return pick(b?.members.find((x) => x.principalId === c.id), []);
    }
    case "view": return pick(m.views.find((v) => v.id === c.id), []);
    case "access_rule": return pick(m.accessRules?.find((r) => r.id === c.id), []);
    case "role_bundle": return pick(m.roleBundles?.find((b) => b.id === c.id), []);
    // All of them: an Undo puts back the whole of what it changed.
    case "portal": return pick(m.portals?.find((p) => p.boardId === c.id), []);
    // The change's id is the setting's property.
    case "workspace": return JSON.stringify(m.workspace?.[c.id as keyof NonNullable<ConfigModel["workspace"]>] ?? null);
    case "folder": return pick(m.folders?.find((f) => f.id === c.id), []);
    default: return "other";
  }
}

/** Refused where anything it changed has changed again since. */
async function undoOps(tx: Tx, actor: Actor, revision: number, unseen: (names: string[]) => void, own = false): Promise<{ ops: ConfigOp[]; base: number }> {
  const ws = actor.principal.workspaceId;
  const r = await visibleRevision(tx, actor, revision);
  if (own && r.appliedBy !== actor.principal.id) throw notFound("change");
  const rest = undoFromHistory(await historyOps(tx, ws), revision);
  if (rest.why) throw new DomainError("validation", `This can't be undone from here. ${rest.why}`, { reason: "cant_undo" });
  const base = Number((await one<{ r: string }>(tx, sql`SELECT config_revision::text AS r FROM workspace WHERE id = ${ws}`))!.r);
  const current = await loadModel(tx, ws);
  if (diffModels(r.before, r.after).some((c) => stateOf(current, c) !== stateOf(r.after, c)))
    throw new DomainError("validation", "What this changed has been changed again since, so it can't be undone. Change it back by hand.", { reason: "changed_since" });
  const ops = [...rest.first, ...rollbackOps(r.after, r.before), ...rest.then];
  // It may not name, or replace a list holding, a field this person can't see, and the refusal doesn't say
  // the name either.
  for (const o of ops) {
    if (o.op !== "set_board_portal") continue;
    const { board } = await resolveBoard(tx, actor, o.board);
    try {
      unseen((await checkPortalFields(tx, actor, board, o)).unseen);
    } catch (e) {
      if (isDomainError(e) && e.code === "validation") throw new DomainError("validation", PORTAL_UNSEEN);
      throw e;
    }
  }
  if (!ops.length) throw new DomainError("validation", "There's nothing left to undo.");
  return { ops, base };
}

/** Read before it is approved. */
export async function proposeUndo(actor: Actor, input: { revision: number }): Promise<ProposalView> {
  const unseen: string[] = [];
  const { ops, base } = await withReadSnapshot((tx) => undoOps(tx, actor, input.revision, (x) => { unseen.push(...x); }));
  try {
    return await proposeChanges(actor, { baseRevision: base, summary: `Undo revision ${input.revision}`, operations: ops }, { kind: "rollback" });
  } catch (e) {
    if (isDomainError(e) && unseen.length) throw new DomainError(e.code, redactUnseen(e.message, unseen));
    throw e;
  }
}

/**
 * The inverse of exactly that revision, through the same authority. Only the person who applied it, and
 * only while nobody has changed the same things since (else: roll back from Configuration's history).
 */
export async function undoInPlace(actor: Actor, input: { revision: number }): Promise<UiState<InPlaceResult>> {
  // So a portal refusal never names a field this person can't see.
  let unseen: string[] = [];
  try {
    if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
    // Bound to one revision, so an edit committed between the check and the proposal makes the proposal stale
    // instead of being overwritten: check again.
    for (let attempt = 0; ; attempt++) {
      const { ops, base } = await withReadSnapshot((tx) => undoOps(tx, actor, input.revision, (x) => { unseen = [...unseen, ...x]; }, true));
      let p: ProposalView;
      try {
        p = await proposeChanges(actor, { baseRevision: base, summary: `Undo revision ${input.revision}`, operations: ops }, { kind: "rollback" });
      } catch (e) {
        if (isDomainError(e) && e.code === "stale_proposal" && attempt < 2) continue;
        throw e;
      }
      if (!p.youCan.approve) return { ok: true, data: proposedOf(p) };
      // Converting back can clear values written since: the same confirm, never applied silently.
      if (needsConfirm(p)) return { ok: true, data: confirmOf(p) };
      return { ok: true, data: await applyMine(actor, p) };
    }
  } catch (e) {
    const out = friendly(e);
    return unseen.length && out.error ? { ...out, error: redactUnseen(out.error, unseen) } : out;
  }
}

/**
 * The same rule as lib/changesets' authorities, read here only to label the UI: this never grants
 * anything.
 */
export async function inPlaceAuthority(tx: Tx, actor: Actor, board: BoardRow): Promise<{ type: boolean; board: boolean }> {
  const p = actor.principal;
  if (actor.channel !== "ui" || p.kind !== "member" || p.deactivatedAt) return { type: false, board: false };
  const admin = p.role === "admin";
  const bs = await rows<{ id: Id; owner_id: Id; visibility: string; active: boolean }>(tx, sql`
    SELECT b.id, b.owner_id, b.visibility, (o.deactivated_at IS NULL AND o.kind = 'member') AS active
    FROM board b JOIN principal o ON o.id = b.owner_id WHERE b.object_type_id = ${board.objectTypeId}`);
  const me = bs.find((b) => b.owner_id === p.id);
  const ownerActive = !!bs.find((b) => b.id === board.id)?.active;
  const onBoard = board.ownerId === p.id || (admin && (board.visibility !== "private" || !ownerActive));
  const single = bs.length > 0 && new Set(bs.map((b) => b.owner_id)).size === 1 && bs.every((b) => b.active);
  const priv = bs.filter((b) => b.visibility === "private").length;
  const owned = single && (priv === 0 || priv === bs.length);
  const onType = owned ? (!!me || (admin && priv === 0)) : admin;
  return { type: onType, board: onBoard };
}

/**
 * Merged into the shared view's definition or, for a board still on its synthesised defaults, those
 * defaults created with the patch. A personal view isn't configuration, so it gets no op.
 */
export async function viewPatchOps(tx: Tx, actor: Actor, boardKey: string, viewKey: string, patch: Record<string, unknown>): Promise<ConfigOp[]> {
  const { board } = await resolveBoard(tx, actor, boardKey);
  const shared = (await listViews(tx, actor, board.id)).filter((v) => !v.personal);
  const hit = shared.find((v) => v.key === viewKey);
  // A view may still name a column archived since: drop those here. Columns this same change set creates are
  // kept.
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const archived = new Set(defs.fields.filter((f) => f.archivedAt).map((f) => f.key));
  const live = (cols: unknown) => (Array.isArray(cols) ? cols.filter((k) => !archived.has(k as string)) : cols);
  if (hit) {
    const def = { ...hit.definition, ...patch };
    return [{ op: "update_view", board: board.key, key: viewKey, set: { definition: { ...def, columns: live(def.columns) } as never } }];
  }
  if (shared.length) return [];
  const defaults = defaultViews(board, defs);
  if (!defaults.some((v) => v.key === viewKey)) return [];
  return defaults.map((v) => ({ op: "create_view", board: board.key, key: v.key, name: v.name, kind: v.kind, position: v.position,
    definition: (v.key === viewKey ? { ...v.definition, ...patch } : v.definition) as never }));
}

type ConfigurationModel = Awaited<ReturnType<typeof describeConfiguration>>["model"];

function calculatedCatalogue(model: ConfigurationModel): CatalogueType[] {
  const live = model.types.filter((t) => !t.archived);
  const keyById = new Map(live.map((t) => [t.id, t.key]));
  const nameByFieldId = new Map(live.flatMap((t) => t.fields.map((f) => [f.id, f.name] as const)));
  const fieldName = (id: unknown) => (id === "title" ? "Title" : id === "$time" ? "Hours logged" : nameByFieldId.get(String(id)) ?? "a field");
  const viaName = (via: unknown) => (via === "children" ? "sub-records" : via === "self" ? "this record" : nameByFieldId.get(String(via)) ?? "a link");

  const typeName = typeLabels(model);
  return live.map((t) => ({
    key: t.key,
    name: typeName(t.key),
    children: live.filter((c) => c.allowedParents.includes(t.key)).map((c) => c.key),
    fields: t.fields.filter((f) => !f.archived).map((f) => ({
      key: f.key, name: f.name, type: f.type,
      ftype: ftypeOf({ type: f.type, options: f.options } as FieldDef) ?? null,
      ...(f.options.targetBoardIds ? { targets: live.filter((source) => model.boards.some((b) =>
        !b.archived && b.objectType === source.key && f.options.targetBoardIds!.includes(b.id))).map((source) => source.key) } : {}),
      ...(f.type === "link" && f.options.targetObjectTypeId ? { target: keyById.get(f.options.targetObjectTypeId) } : {}),
    })),
    computed: t.fields.filter((f) => !f.archived && ["formula", "lookup", "rollup"].includes(f.type)).map((f) => ({
      key: f.key, name: f.name, type: f.type as BuilderKind,
      summary: f.type === "formula" ? `= ${f.options.formula ?? ""}`
        : f.type === "lookup" ? `${fieldName(f.options.sourceField)} via ${viaName(f.options.via)}`
        : `${f.options.agg ?? "count"} of ${f.options.sourceField ? fieldName(f.options.sourceField) : "records"} via ${viaName(f.options.via)}`,
    })),
  }));
}

export interface ColumnsPanelContext {
  typeName: string;
  /** That the person can read: its columns show there too. */
  sharedWith: string[];
  /** And what this type's records may sit under. */
  targets: Array<{ key: string; name: string }>;
  boards?: Array<{ id: string; key: string; name: string; type: string }>;
  progress?: Array<{ via: string; childType?: string; title: string; status: string }>;
  allowedParents: string[];
  calculated: CatalogueType[];
}

/** From describeConfiguration, so what the person can't read is left out. */
export async function columnsPanel(actor: Actor, boardKey: string): Promise<UiState<ColumnsPanelContext>> {
  try {
    const { model } = await describeConfiguration(actor);
    const board = model.boards.find((b) => b.key === boardKey && !b.archived);
    const type = board && model.types.find((t) => t.key === board.objectType);
    if (!board || !type) throw notFound("board");
    return { ok: true, data: {
      typeName: type.name,
      sharedWith: model.boards.filter((b) => b.objectType === type.key && b.key !== board.key && !b.archived).map((b) => b.name),
      boards: model.boards.filter((b) => !b.archived).map((b) => ({
        id: b.id, key: b.key, name: b.name, type: model.types.find((t) => t.key === b.objectType)?.name ?? b.objectType,
      })),
      targets: model.types.filter((t) => !t.archived).map((t) => ({ key: t.key, name: typeLabels(model)(t.key) })),
      progress: model.types.filter((t) => !t.archived).flatMap((t) => {
        const links = type.fields.filter((f) => !f.archived && f.type === "link" && f.options.targetObjectTypeId === t.id);
        const sources = [
          ...links.map((f) => ({ via: f.key, label: f.name })),
          ...(t.allowedParents.includes(type.key) ? [{ via: "children", childType: t.key, label: `Sub-items (${t.name})` }] : []),
        ];
        return sources.flatMap(({ label, ...source }) => t.fields.filter((f) => !f.archived && f.type === "status")
          .map((f) => ({ ...source, status: f.key, title: `${label} · ${f.name}` })));
      }),
      allowedParents: [...type.allowedParents],
      calculated: calculatedCatalogue(model),
    } };
  } catch (e) {
    return toUiError(e);
  }
}
