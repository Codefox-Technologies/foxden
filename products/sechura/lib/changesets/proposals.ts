import { createHash } from "node:crypto";
import { logError } from "@/lib/ops/log";
import { sql } from "drizzle-orm";
import { loadActor, loadSystemPrincipal, systemActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import { loadTypeDefs } from "@/lib/core/defs";
import { capabilitiesOf, isMachineChannel, requireCapability, requireUiRecentAuth } from "@/lib/access/capabilities";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import { fieldType } from "@/lib/core/fields/registry";
import type { FieldDef, Id } from "@/lib/core/types";
import { readableRecordRefs, type LinkRef } from "@/lib/core/records/read";
import { getDb } from "@/lib/db/client";
import { one, pgCode, rows, toDate, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { boardOf, classifyOp, isMachineForbidden, isOwnerGoverned, machineForbiddenIssues, maxRisk, type Risk } from "./classify";
import { automationReach, isAutomationOp } from "@/lib/automations/engine/publish";
import { definitionWritesClientAccount, mayListClientAccounts } from "@/lib/clients/accounts";
import { cfgReach, isCfgOp } from "@/lib/cfg/apply";
import { accessReach, isAccessOp } from "@/lib/access/rules/apply";
import { describeConfigOps } from "@/lib/cfg/describe";
import { enqueueJob } from "@/lib/jobs/service";
import { CONVERSION_BUDGET, conversionToRestore, dryRunConversion, expandConversionHistory, type ConversionReport } from "./conversion/convert";
import { planTarget } from "./conversion/rules";
import { executeOps, Resolver } from "./execute";
import { diffModels, loadModel, type Change, type ConfigModel } from "./model";
import { redactLayout } from "@/lib/core/card/layout";
import { MAX_OPERATIONS, parseChangeSet, validationError, type ChangeSet, type ConfigOp, type Issue } from "./ops";
import { HISTORY_OPS, rollbackOps, undoFromHistory } from "./rollback";
import { createProjectTasks, type ProjectTask } from "./tasks";
import type { BoardClientReport } from "@/lib/clients/board-client";
import { syncIdentityMap } from "@/lib/config/identity";
import { createdEntityKey, isTemplateKey, namespaceOf } from "@/lib/config/keys";
import { restoresOutsiderPolicy } from "@/lib/core/approvals/policy";
import { loadAiSettings } from "@/lib/ai/settings";

/**
 * Change sets: propose, approve, apply, rollback.
 * propose: any principal with config.propose. The set is run for real in a transaction that is rolled
 * back; the server classifies risk and works out who must approve.
 * approve: only from the app with a recent sign-in, bound to the proposal's (id, version, hash, base
 * revision). A board's OWNER approves its membership and visibility, and everything on it when it is
 * private.
 * apply: one transaction under the workspace config lock. The base revision must still be current, and
 * approvals are re-checked against the approvers' CURRENT authority. A machine applies only what is fully
 * approved, or all-additive sets where self-apply is on for its credential.
 * Visibility: one touching a PRIVATE board is seen only by its proposer and that board's owner; otherwise
 * by the proposer, admins and the owners of the boards it touches. Anyone else gets `not_found`.
 */

/**
 * Per principal. A person in the app gets ten times an agent's: the builders save every click as its own
 * change set.
 */
export const RATE_LIMIT = { proposals: 30, uiProposals: 300, windowMs: 10 * 60 * 1000 };
export const MAX_AFFECTED_RECORDS = 5_000;

/**
 * An admin; a board's owner (`owner:<board>`); or a non-private board's owner OR an admin
 * (`board:<board>`).
 */
export type Authority = "admin" | `owner:${string}` | `board:${string}`;

export interface OpReview {
  index: number;
  op: ConfigOp["op"];
  risk: Risk;
  authority: Authority;
  /** Records the operation affects, where that means something (archive, required, conversion). */
  affectedRecords?: number;
  /** Why an admin has to approve an op its board's owner otherwise applies alone. */
  adminBecause?: string;
  /** set_board_client: what it means for the board's records. */
  boardClient?: BoardClientReport;
}
export interface Review {
  changes: Change[];
  ops: OpReview[];
  conversions: Array<{ index: number; report: ConversionReport }>;
  expectedBlockingMs: number;
  requiresMaintenanceWindow: boolean;
  /**
   * About how many AI column values this set makes compute again, and the workspace's daily limit. Absent
   * when none. "About": a value whose data comes out the same is reused, with no call.
   */
  aiRecompute?: { values: number; dailyCap: number };
  tasks?: ProjectTask[];
}

export function aiRecomputeText(r: NonNullable<Review["aiRecompute"]>): string {
  const n = r.values.toLocaleString("en-GB");
  return `About ${n} AI column value${r.values === 1 ? "" : "s"} will be computed again, one model call each where its data changed. ` +
    `The workspace's daily limit of ${r.dailyCap.toLocaleString("en-GB")} bounds it: values over the limit show "Daily limit reached" until someone runs them again.`;
}

/** A person (any builder, API or agent connection), or the in-app assistant drafting for its proposer. */
export type ProposalOrigin = "person" | "assistant";
/** Must match 0050's CHECK. */
export const MAX_RECORDS_READ = 500;

export interface ProposalView {
  id: Id; version: number; status: string; kind: string; summary: string | null;
  proposer: { id: Id; name: string; kind: string }; channel: string;
  origin: ProposalOrigin;
  /** As THIS reader can open them now; the ones they can't are only counted. Empty for a person's proposal. */
  recordsRead: { shown: LinkRef[]; hidden: number };
  /**
   * An assistant draft its proposer hasn't sent for review yet. Only they can see it, so nothing the
   * assistant was shown reaches anyone else before they have read it.
   */
  held: boolean;
  baseRevision: number; hash: string; risk: Risk;
  authorities: Array<{ authority: Authority; label: string; satisfied: boolean }>;
  review: Review;
  operations: ConfigOp[];
  approvals: Array<{ approverId: Id; approver: string; authorities: string[]; at: Date }>;
  appliedRevision: number | null;
  lastError: { code: string; message: string; details?: unknown } | null;
  createdAt: Date;
  /** For the reader: what they may do with it now. */
  youCan: { approve: boolean; apply: boolean };
  /** Open, but the configuration has since changed: it must be rebased first. */
  stale: boolean;
}

/** Canonical JSON: sorted keys, no whitespace, undefined dropped. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonicalJson(x))).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}
export const proposalHash = (baseRevision: number, operations: ConfigOp[]) =>
  createHash("sha256").update(canonicalJson({ baseRevision, operations })).digest("hex");

async function lockWorkspace(tx: Tx, workspaceId: Id): Promise<number> {
  const w = await one<{ config_revision: string }>(tx, sql`SELECT config_revision FROM workspace WHERE id = ${workspaceId} FOR NO KEY UPDATE`);
  if (!w) throw notFound("workspace");
  return Number(w.config_revision);
}

async function systemFor(tx: Tx, workspaceId: Id): Promise<Actor> {
  return systemActor(await loadSystemPrincipal(tx, workspaceId));
}

const ROLLBACK = Symbol("preview-rollback");

interface Touch { boardIds: Id[]; privateOwners: Id[]; newPrivateOwners: Id[]; newPrivateUnowned: boolean }

interface Analysis {
  baseRevision: number;
  risk: Risk;
  authorities: Authority[];
  review: Review;
  touch: Touch;
}

/** Read before any op runs. */
async function analyse(tx: Tx, actor: Actor, ops: ConfigOp[], opts: { dryRun?: boolean } = {}): Promise<{ opReviews: OpReview[]; touch: Touch; authorities: Set<Authority>; risk: Risk; dryRuns: Map<number, ConversionReport> }> {
  const ws = actor.principal.workspaceId;
  const r = new Resolver(tx, ws, actor);
  await r.init();
  const touch: Touch = { boardIds: [], privateOwners: [], newPrivateOwners: [], newPrivateUnowned: false };
  const authorities = new Set<Authority>();
  const opReviews: OpReview[] = [];
  const dryRuns = new Map<number, ConversionReport>();
  const newBoards = new Set(ops.flatMap((o) => (o.op === "create_board" ? [o.key] : [])));
  const newTypes = new Set(ops.flatMap((o) => (o.op === "create_object_type" ? [o.key] : [])));
  let risk: Risk = "additive_safe";

  for (const [index, op] of ops.entries()) {
    let field: FieldDef | undefined;
    let affectedRecords: number | undefined;
    const existingField = async (typeKey: string, key: string) => {
      try { return await r.field(typeKey, key, { archived: true }); } catch { return null; }
    };
    if (op.op === "update_field" || op.op === "archive_field" || op.op === "convert_field" || op.op === "restore_field") {
      const hit = await existingField(op.objectType, op.key);
      field = hit?.field;
      if (hit && op.op === "convert_field" && opts.dryRun !== false) {
        const restoreFrom = op.restoreValues ? await conversionToRestore(tx, hit.field.id, op.toType) : null;
        try {
          const options = planTarget(hit.field, op.toType, op.options as never, { restore: !!restoreFrom });
          const rep = await dryRunConversion(tx, hit.defs, { field: hit.field, toType: op.toType, options, restoreFrom, viewers: [await loadAccessScope(tx, actor)] });
          dryRuns.set(index, rep);
          affectedRecords = rep.records;
        } catch { /* the preview run reports the problem at this op */ }
      }
      if (hit && op.op === "archive_field") affectedRecords = await recordsWithValue(tx, hit.defs.tableName, hit.field);
      if (hit && op.op === "update_field" && op.set.required === true) {
        affectedRecords = (await recordsOfType(tx, hit.defs.tableName)) - (await recordsWithValue(tx, hit.defs.tableName, hit.field));
      }
    }
    if (op.op === "archive_board") {
      const board = await one<{ id: Id; table_name: string }>(tx, sql`
        SELECT b.id, t.table_name FROM board b JOIN object_type t ON t.id = b.object_type_id WHERE b.workspace_id = ${ws} AND b.key = ${op.key}`);
      if (board) affectedRecords = Number((await one<{ n: string }>(tx, sql`SELECT count(*)::text AS n FROM ${sql.identifier(board.table_name)} WHERE board_id = ${board.id} AND archived_at IS NULL`))!.n);
    }
    const risk1 = classifyOp(op, { field });
    risk = maxRisk(risk, risk1);

    let authority: Authority = "admin";
    if (isAutomationOp(op) || isCfgOp(op) || isAccessOp(op)) {
      // An automation, SLA policy or recurrence rule acts on every board it reaches, so each private one's owner
      // approves AND an admin approves for any that isn't private. Calendars and role bundles name no board: an
      // admin. An access rule reaches its board, or every board of its type.
      const reach = isAutomationOp(op) ? await automationReach(tx, r, ws, op) : isAccessOp(op) ? await accessReach(tx, r, ws, op) : await cfgReach(tx, r, ws, op);
      const opAuth = new Set<Authority>(reach.defaultScope ? ["admin"] : []);
      // An automation that sets or clears a record's client account is an admin's to approve on any board. On a
      // private board whose owner isn't an admin, checkPrivateScope then refuses it.
      if (isAutomationOp(op) && (await automationWritesClientAccount(tx, ws, op))) opAuth.add("admin");
      for (const id of reach.boardIds) {
        const b = await one<{ visibility: string; owner_id: Id; active: boolean }>(tx, sql`
          SELECT b.visibility, b.owner_id, (p.deactivated_at IS NULL AND p.kind = 'member') AS active FROM board b JOIN principal p ON p.id = b.owner_id WHERE b.id = ${id}`);
        if (!b) continue;
        if (!touch.boardIds.includes(id)) touch.boardIds.push(id);
        if (b.visibility !== "private") { opAuth.add("admin"); continue; }
        if (!touch.privateOwners.includes(b.owner_id)) touch.privateOwners.push(b.owner_id);
        opAuth.add(b.active ? `owner:${id}` : "admin");
      }
      if (!opAuth.size) opAuth.add("admin");
      for (const x of opAuth) authorities.add(x);
      opReviews.push({ index, op: op.op, risk: risk1, authority: opAuth.has("admin") ? "admin" : [...opAuth][0]!, ...(affectedRecords !== undefined ? { affectedRecords } : {}) });
      continue;
    }
    // A change to a type whose boards all belong to one active owner is that owner's: alone on private boards,
    // or an admin too on shared ones. Otherwise an admin; where a private board uses the type, each private
    // board's owner as well. checkPrivateScope refuses what nobody can see whole, so a type two owners keep on
    // private boards is frozen until it is split.
    const tkey = typeKeyOf(op);
    if (tkey && !newTypes.has(tkey)) {
      const scoped = await typeBoards(tx, ws, tkey);
      if (scoped) {
        for (const b of scoped.boards) {
          if (!touch.boardIds.includes(b.id)) touch.boardIds.push(b.id);
          if (b.private && !touch.privateOwners.includes(b.ownerId)) touch.privateOwners.push(b.ownerId);
        }
        const auths = [...new Set(scoped.boards.map((b): Authority => (!b.private ? (scoped.singleOwner ? `board:${b.id}` : "admin") : b.active ? `owner:${b.id}` : "admin")))];
        // An entry rule is evaluated as System, so one that looks at linked records answers questions about
        // records the mover may not be able to read: an admin's decision.
        if (entryRuleLooksAtLinks(op)) auths.push("admin");
        // It sends record data to a model, so a private board's owner approves for their own board, and an admin
        // for any board of the type that isn't private.
        if (isAiColumnOp(op, field) && scoped.boards.some((b) => !b.private)) auths.push("admin");
        // Archiving or converting a column a shared automation or policy depends on would switch off governance an
        // admin approved.
        let adminBecause: string | undefined;
        if (field && (op.op === "archive_field" || op.op === "convert_field") && !auths.includes("admin") && (await sharedDependents(tx, ws, field)) > 0) {
          auths.push("admin");
          adminBecause = "An automation or policy on a shared board uses this column, so a manager approves archiving or converting it.";
        }
        for (const x of auths) authorities.add(x);
        opReviews.push({ index, op: op.op, risk: risk1, authority: auths.includes("admin") ? "admin" : auths[0]!, ...(affectedRecords !== undefined ? { affectedRecords } : {}), ...(adminBecause ? { adminBecause } : {}) });
        continue;
      }
    }
    // A new board on a type used only by someone's private boards would make its columns an admin's to change,
    // so it needs each such owner too, unless it is another private board of that same owner.
    if (op.op === "create_board" && !newTypes.has(op.objectType)) {
      let newOwner: Id | null = null;
      if (op.owner) { try { newOwner = (await r.principal(op.owner)).id; } catch { /* refused by the preview run */ } }
      const priv = await rows<{ id: Id; owner_id: Id }>(tx, sql`
        SELECT b.id, b.owner_id FROM board b JOIN object_type t ON t.id = b.object_type_id JOIN principal p ON p.id = b.owner_id
        WHERE t.workspace_id = ${ws} AND t.key = ${op.objectType} AND b.visibility = 'private' AND p.deactivated_at IS NULL AND p.kind = 'member'`);
      for (const b of priv) {
        if (op.visibility === "private" && newOwner === b.owner_id) continue;
        if (!touch.boardIds.includes(b.id)) touch.boardIds.push(b.id);
        if (!touch.privateOwners.includes(b.owner_id)) touch.privateOwners.push(b.owner_id);
        authorities.add(`owner:${b.id}`);
      }
    }
    const bkey = boardOf(op);
    if (bkey && !newBoards.has(bkey)) {
      let b: Awaited<ReturnType<Resolver["board"]>> | null = null;
      try { b = await r.board(bkey, { archived: true }); } catch { /* unknown: the preview run refuses it */ }
      if (b) {
        if (!touch.boardIds.includes(b.id)) touch.boardIds.push(b.id);
        const owner = await one<{ active: boolean }>(tx, sql`SELECT (deactivated_at IS NULL AND kind = 'member') AS active FROM principal WHERE id = ${b.ownerId}`);
        const ownerActive = !!owner?.active;
        if (b.visibility === "private") {
          if (!touch.privateOwners.includes(b.ownerId)) touch.privateOwners.push(b.ownerId);
          authority = ownerActive ? `owner:${b.id}` : "admin";
        } else if (isOwnerGoverned(op) && ownerActive) {
          // Membership, visibility and presets are the owner's alone.
          authority = `owner:${b.id}`;
        } else if (ownerActive) {
          // The board's own name, views and archiving: its owner or an admin.
          authority = `board:${b.id}`;
        }
      }
    }
    // A manager's, whoever owns the board: a member may start a project and own it at once.
    if (op.op === "set_board_client") authorities.add("admin");
    if (op.op === "create_board" && op.visibility === "private") {
      if (op.owner) {
        try {
          const p = await r.principal(op.owner);
          if (!touch.newPrivateOwners.includes(p.id)) touch.newPrivateOwners.push(p.id);
        } catch { }
      } else touch.newPrivateUnowned = true;
    }
    // A reference board's records are reachable from every client account's links, so an admin decides too.
    if (op.op === "set_board_reference" && authority !== "admin") authorities.add("admin");
    authorities.add(authority);
    opReviews.push({ index, op: op.op, risk: risk1, authority, ...(affectedRecords !== undefined ? { affectedRecords } : {}) });
  }
  return { opReviews, touch, authorities, risk, dryRuns };
}

/**
 * The proposed definition, else the stored current one: a change of name, boards or preset, or a restore,
 * keeps what it does.
 */
async function automationWritesClientAccount(tx: Tx, ws: Id, op: ConfigOp): Promise<boolean> {
  if (op.op === "create_automation") return definitionWritesClientAccount(op.definition);
  if (op.op === "update_automation" && op.set.definition !== undefined) return definitionWritesClientAccount(op.set.definition);
  if (op.op !== "update_automation" && op.op !== "restore_automation") return false;
  const cur = await one<{ d: unknown }>(tx, sql`
    SELECT v.definition AS d FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
    WHERE a.workspace_id = ${ws} AND a.key = ${op.key}`);
  return definitionWritesClientAccount(cur?.d);
}

/** Whether a stage op sets an entry rule with a `linked` condition anywhere in it. */
/**
 * Adding one, changing what it sends, or restoring an archived one. Archiving stops the sending, so it
 * stays its owner's like any column.
 */
function isAiColumnOp(op: ConfigOp, field: FieldDef | undefined): boolean {
  if (op.op === "create_field") return op.type === "ai";
  if (op.op === "update_field") return op.set.ai !== undefined || (field?.type === "ai" && op.set.choices !== undefined);
  if (op.op === "restore_field") return field?.type === "ai";
  return false;
}

function entryRuleLooksAtLinks(op: ConfigOp): boolean {
  const rule = op.op === "create_stage" ? op.entryRule : op.op === "update_stage" ? op.set.entryRule : undefined;
  const walk = (c: unknown): boolean => {
    if (!c || typeof c !== "object") return false;
    const o = c as Record<string, unknown>;
    if ("linked" in o) return true;
    if (Array.isArray(o.all)) return o.all.some(walk);
    if (Array.isArray(o.any)) return o.any.some(walk);
    return "not" in o && walk(o.not);
  };
  return walk(rule);
}

function typeKeyOf(op: ConfigOp): string | null {
  switch (op.op) {
    case "create_field": case "update_field": case "archive_field": case "restore_field": case "convert_field":
    case "create_stage": case "update_stage": case "archive_stage": case "restore_stage":
      return op.objectType;
    case "update_object_type": case "archive_object_type": case "restore_object_type":
      return op.key;
    default: return null;
  }
}

/**
 * Archived boards too, when they all belong to ONE active owner or any of them is private. Null otherwise:
 * an admin.
 */
async function typeBoards(tx: Tx, ws: Id, typeKey: string): Promise<{ singleOwner: boolean; boards: Array<{ id: Id; ownerId: Id; private: boolean; active: boolean }> } | null> {
  const bs = await rows<{ id: Id; owner_id: Id; visibility: string; active: boolean }>(tx, sql`
    SELECT b.id, b.owner_id, b.visibility, (p.deactivated_at IS NULL AND p.kind = 'member') AS active
    FROM board b JOIN object_type t ON t.id = b.object_type_id JOIN principal p ON p.id = b.owner_id
    WHERE t.workspace_id = ${ws} AND t.key = ${typeKey} ORDER BY b.id`);
  if (!bs.length) return null;
  const singleOwner = new Set(bs.map((b) => b.owner_id)).size === 1 && bs.every((b) => b.active);
  if (!singleOwner && !bs.some((b) => b.visibility === "private")) return null;
  return { singleOwner, boards: bs.map((b) => ({ id: b.id, ownerId: b.owner_id, private: b.visibility === "private", active: b.active })) };
}

/**
 * Live automations and policies on boards that aren't private that depend on this field. Counted, never
 * named. An SLA policy with no board list means the shared boards.
 */
async function sharedDependents(tx: Tx, ws: Id, f: FieldDef): Promise<number> {
  const r = await one<{ n: number }>(tx, sql`
    SELECT (
      (SELECT count(*) FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
        WHERE a.workspace_id = ${ws} AND a.archived_at IS NULL
          AND (v.refs->'fields') @> jsonb_build_array(${f.id}::text)
          AND EXISTS (SELECT 1 FROM automation_grant g JOIN board b ON b.id = g.board_id WHERE g.automation_id = a.id AND b.visibility <> 'private'))
      + (SELECT count(*) FROM sla_policy p JOIN sla_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
        WHERE p.workspace_id = ${ws} AND p.object_type_id = ${f.objectTypeId} AND p.archived_at IS NULL
          AND jsonb_path_exists(v.definition, 'strict $.** ? (@ == $id)', jsonb_build_object('id', ${f.id}::text))
          AND (NOT (v.definition->'match' ? 'boardIds')
               OR EXISTS (SELECT 1 FROM board b WHERE b.id::text IN (SELECT jsonb_array_elements_text(v.definition->'match'->'boardIds')) AND b.visibility <> 'private')))
      + (SELECT count(*) FROM approval_policy p JOIN approval_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
        WHERE p.workspace_id = ${ws} AND p.object_type_id = ${f.objectTypeId} AND p.archived_at IS NULL
          AND jsonb_path_exists(v.definition, 'strict $.** ? (@ == $k || @ == $id)', jsonb_build_object('k', ${f.key}::text, 'id', ${f.id}::text))
          AND EXISTS (SELECT 1 FROM board b WHERE b.object_type_id = ${f.objectTypeId} AND b.visibility <> 'private'))
    )::int AS n`);
  return r?.n ?? 0;
}

async function recordsOfType(tx: Tx, table: string): Promise<number> {
  return Number((await one<{ n: string }>(tx, sql`SELECT count(*)::text AS n FROM ${sql.identifier(table)} WHERE archived_at IS NULL`))!.n);
}
async function recordsWithValue(tx: Tx, table: string, f: FieldDef): Promise<number> {
  const storage = fieldType(f.type).storage;
  if (f.columnName) return Number((await one<{ n: string }>(tx, sql`SELECT count(*)::text AS n FROM ${sql.identifier(table)} WHERE ${sql.identifier(f.columnName)} IS NOT NULL AND archived_at IS NULL`))!.n);
  if (storage === "multi") return Number((await one<{ n: string }>(tx, sql`SELECT count(DISTINCT record_id)::text AS n FROM record_multi WHERE field_id = ${f.id}`))!.n);
  if (storage === "link") return Number((await one<{ n: string }>(tx, sql`SELECT count(DISTINCT from_record)::text AS n FROM record_link WHERE field_id = ${f.id}`))!.n);
  return 0;
}

/** Exactly one owner, who can approve every op in it. */
async function checkPrivateScope(tx: Tx, a: { touch: Touch; authorities: Set<Authority> }): Promise<void> {
  const owners = new Set([...a.touch.privateOwners]);
  if (owners.size > 1) throw validationError([{ path: ["operations"], code: "private_scope", message: "A change set can touch the private boards of only one owner." }]);
  if (owners.size === 1 && a.authorities.has("admin")) {
    const [ownerId] = [...owners];
    const o = await one<{ role: string | null }>(tx, sql`SELECT role FROM principal WHERE id = ${ownerId}`);
    if (o?.role !== "admin") {
      throw validationError([{ path: ["operations"], code: "private_scope", message: "Changes to a private board have to be proposed on their own: only its owner can see them." }]);
    }
  }
}

async function preview(actor: Actor, cs: ChangeSet): Promise<Analysis> {
  let result: Analysis | undefined;
  try {
    await getDb().transaction(async (tx) => {
      result = await previewIn(tx, actor, cs);
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return result!;
}

/** For the caller to roll back; or, with `applyAs`, a template's change set run for real under that id. */
async function previewIn(tx: Tx, actor: Actor, cs: ChangeSet, applyAs?: Id): Promise<Analysis & { before: ConfigModel; after: ConfigModel }> {
  await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
  const ws = actor.principal.workspaceId;
  const rev = await lockWorkspace(tx, ws);
  if (cs.baseRevision !== undefined && cs.baseRevision !== rev) {
    throw new DomainError("stale_proposal", `The configuration has moved on (revision ${rev}, not ${cs.baseRevision}). Describe the workspace again and re-propose.`, { currentRevision: rev });
  }
  const a = await analyse(tx, actor, cs.operations);
  await checkPrivateScope(tx, a);
  if (applyAs && !templateAutoApply(actor, { kind: "template", risk: a.risk, operations: cs.operations }, await anyPrivate(tx, a.touch.boardIds))) {
    throw reReview("It isn't additive-safe, so people approve it.", { risk: a.risk });
  }
  const system = await systemFor(tx, ws);
  const before = await loadModel(tx, ws);
  // Every AI value the ops dirty takes a later epoch than this.
  const epoch = (await one<{ v: string }>(tx, sql`SELECT nextval('computed_epoch')::text AS v`))!.v;
  const exec = await executeOps(tx, cs.operations, applyAs
    ? { mode: "apply", workspaceId: ws, system, proposer: actor, defaultOwnerId: null, proposal: { id: applyAs, version: 1 }, appliedBy: actor.principal.id, applier: actor }
    : { mode: "preview", workspaceId: ws, system, proposer: actor, dryRuns: a.dryRuns, defaultOwnerId: await previewOwner(tx, actor) });
  await syncIdentityMap(tx, ws); // A key is never reused: refused here, before anyone approves.
  const after = await loadModel(tx, ws);
  const conversions = [...exec.conversions.entries()].map(([index, report]) => ({ index, report }));
  for (const [index, report] of exec.boardClients) {
    const r = a.opReviews.find((x) => x.index === index);
    if (r) Object.assign(r, { boardClient: report, ...(report.given ? { affectedRecords: report.given } : {}) });
  }
  for (const c of conversions) {
    const r = a.opReviews.find((x) => x.index === c.index);
    if (r) r.affectedRecords = c.report.records;
  }
  const affected = affectedByNonConversions(a.opReviews);
  if (affected > MAX_AFFECTED_RECORDS) {
    throw validationError([{ path: ["operations"], code: "caps_exceeded", message: `This change set affects ${affected} records; the limit is ${MAX_AFFECTED_RECORDS}. Split it up.` }]);
  }
  const blocking = conversions.reduce((s, c) => s + c.report.expectedBlockingMs, 0);
  const aiValues = (await one<{ n: number }>(tx, sql`
    SELECT count(*)::int AS n FROM computed_dirty d JOIN field f ON f.id = d.field_id
    WHERE d.workspace_id = ${ws} AND f.type = 'ai' AND d.latest > ${epoch}::bigint`))!.n;
  const aiRecompute = aiValues > 0 ? { values: aiValues, dailyCap: (await loadAiSettings(tx, ws)).caps.columnDaily } : undefined;
  return {
    before, after,
    baseRevision: rev, risk: a.risk, authorities: [...a.authorities].sort() as Authority[], touch: a.touch,
    review: {
      changes: [...diffModels(before, after, { ownedByApprover: unownedBoards(cs.operations) }), ...describeConfigOps(cs.operations)], ops: a.opReviews, conversions,
      // Conversions of one change set block in sequence, so the budget applies to their total.
      expectedBlockingMs: blocking, requiresMaintenanceWindow: blocking > CONVERSION_BUDGET.activationMs,
      ...(aiRecompute ? { aiRecompute } : {}),
    },
  };
}

/**
 * Inside the install's own transaction. `apply` is for what nobody has to approve: the run that checks it
 * is the run that stands. Anything else is checked, undone, and kept for people to approve. `record` notes
 * its changes against the install before it settles.
 */
export async function proposeInstall(tx: Tx, system: Actor, input: { operations: ConfigOp[]; summary: string },
  o: { namespace: string; apply: boolean; record: (proposalId: Id) => Promise<void> }): Promise<{ id: Id; revision: number }> {
  const cs = parseChangeSet(input);
  await checkReservedKeys(system, cs.operations, o.namespace);
  const id = newId();
  let a!: Awaited<ReturnType<typeof previewIn>>;
  if (o.apply) a = await previewIn(tx, system, cs, id);
  else await tx.transaction(async (sp) => { a = await previewIn(sp, system, cs); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  await insertVersion(tx, system, id, 1, cs, a, "template", { origin: "person", recordsRead: [], held: false });
  await o.record(id);
  return { id, revision: o.apply ? await keepRevision(tx, system, { id, version: 1, kind: "template", base_revision: a.baseRevision, hash: proposalHash(a.baseRevision, cs.operations), operations: cs.operations }, a) : a.baseRevision };
}

async function keepRevision(tx: Tx, actor: Actor, p: Pick<ProposalRow, "id" | "version" | "kind" | "hash" | "operations"> & { base_revision: string | number }, s: { before: ConfigModel; after: ConfigModel }): Promise<number> {
  const ws = actor.principal.workspaceId;
  const revision = await lockWorkspace(tx, ws);
  await tx.execute(sql`
    INSERT INTO config_revision (workspace_id, revision, base_revision, proposal_id, proposal_version, proposal_hash,
      operations, snapshot_before, snapshot_after, applied_by, channel)
    VALUES (${ws}, ${revision}, ${p.base_revision}, ${p.id}, ${p.version}, ${p.hash}, ${JSON.stringify(p.operations)}::jsonb,
      ${JSON.stringify(s.before)}::jsonb, ${JSON.stringify(s.after)}::jsonb, ${actor.principal.id}, ${actor.channel})`);
  await tx.execute(sql`UPDATE config_proposal SET status = 'applied', applied_revision = ${revision}, last_error = NULL WHERE id = ${p.id} AND version = ${p.version}`);
  // The install's base advances in this same transaction.
  if (p.kind === "template") await (await import("@/lib/templates/settle")).settleTemplateProposal(tx, p.id, "applied");
  return revision;
}

const affectedByNonConversions = (reviews: OpReview[]) =>
  reviews.filter((r) => r.op !== "convert_field").reduce((s, r) => s + (r.affectedRecords ?? 0), 0);

/** The approver owns them at apply. */
const unownedBoards = (ops: ConfigOp[]): Set<string> =>
  new Set(ops.flatMap((op) => (op.op === "create_board" && !op.owner ? [op.key] : [])));

/** Preview only: a stand-in for the owner resolved at apply. */
async function previewOwner(tx: Tx, actor: Actor): Promise<Id | null> {
  if (actor.principal.kind === "member") return actor.principal.id;
  return (await one<{ id: Id }>(tx, sql`
    SELECT id FROM principal WHERE workspace_id = ${actor.principal.workspaceId} AND kind = 'member' AND role = 'admin'
      AND deactivated_at IS NULL ORDER BY created_at LIMIT 1`))?.id ?? null;
}

export interface ProposeOptions {
  /**
   * `project` is startProject's alone: its operations are composed on the server, and its proposer may apply
   * it unapproved.
   */
  kind?: "change_set" | "rollback" | "template" | "project";
  /** That install alone creates `tpl.<namespace>.` keys. */
  namespace?: string;
  /** `assistant`: validated as a machine channel whatever the person's own channel, and only ever a proposal. */
  origin?: ProposalOrigin;
  /** With origin `assistant`: ids, deduplicated, at most MAX_RECORDS_READ. */
  recordsRead?: Id[];
  /** Chosen by the sheet that sends it, so a second press finds the first instead of making another. */
  id?: Id;
  /** A new project's tasks, and the lines a reviewer reads them by. */
  tasks?: { list: ProjectTask[]; lines: Change[] };
}

export async function proposeChanges(actor: Actor, input: unknown, opts: ProposeOptions = {}): Promise<ProposalView> {
  requireCapability(actor, "config.propose");
  const cs = parseChangeSet(input);
  await checkReservedKeys(actor, cs.operations, opts.namespace ?? null);
  const origin: ProposalOrigin = opts.origin ?? "person";
  const machine = isMachineChannel(actor.channel) || origin === "assistant";
  if (machine) {
    const issues: Issue[] = cs.operations.flatMap((op, i) => op.op === "create_board" && op.owner
      ? [{ path: ["operations", i, "owner"], code: "forbidden_operation", message: "Ownership is set by people in the app: an agent's board is owned by the person who approves it." }]
      : []);
    issues.push(...machineForbiddenIssues(cs.operations));
    // Restoring an approval policy that asks clients or addresses is machine-forbidden too: its stored
    // definition decides.
    for (const i of await withReadSnapshot((tx) => restoresOutsiderPolicy(tx, actor.principal.workspaceId, cs.operations)))
      issues.push({ path: ["operations", i], code: "forbidden_operation", message: "An approval policy that asks clients or email addresses is restored by people in the app, never over an API or agent connection." });
    if (issues.length) throw validationError(issues);
  }
  // The assistant's drafts and a key's proposals count against the machine limit, apart from the person's
  // own builder saves.
  const recent = await withReadSnapshot((tx) => one<{ n: string }>(tx, sql`
    SELECT count(*)::text AS n FROM config_proposal
    WHERE proposer_id = ${actor.principal.id} AND version = 1 AND created_at > now() - make_interval(secs => ${RATE_LIMIT.windowMs / 1000})
      ${origin === "assistant" ? sql`AND origin = 'assistant'` : actor.channel !== "ui" ? sql`AND channel <> 'ui'` : sql``}`));
  // The System's own proposals aren't a principal's to rate-limit.
  if (actor.channel !== "internal" && Number(recent?.n ?? 0) >= (origin === "assistant" || actor.channel !== "ui" ? RATE_LIMIT.proposals : RATE_LIMIT.uiProposals)) throw new DomainError("rate_limited", "Too many proposals in the last few minutes. Wait a little and try again.");

  await expandPending(); // Best effort: a rollback reads staged history too.
  const a = await preview(actor, cs);
  const id = opts.id ?? newId();
  if (opts.tasks?.list.length) {
    a.review.tasks = opts.tasks.list;
    a.review.changes.push(...opts.tasks.lines);
  }
  const recordsRead = origin === "assistant" ? [...new Set(opts.recordsRead ?? [])].slice(0, MAX_RECORDS_READ) : [];
  // The assistant's draft is held for its proposer until they send it for review.
  await withCommandTx(async (tx) => {
    await insertVersion(tx, actor, id, 1, cs, a, opts.kind ?? "change_set", { origin, recordsRead, held: origin === "assistant" });
    // Asked before it is kept: the approval that follows would refuse, and leave a duplicate waiting on
    // Changes.
    if (machine || actor.channel !== "ui" || actor.recentAuth) return;
    const row = (await loadRow(tx, actor, id))!;
    if (startsOwnProject(actor, row)) return;
    const mine = await authoritiesOf(tx, actor.principal.id, row);
    if (a.authorities.some((x) => mine.has(x))) requireUiRecentAuth(actor);
  });
  return getProposal(actor, id);
}

/**
 * Only the install that owns a namespace creates its `tpl.` keys, or the System for an install the
 * workspace already has. Existing such entities are changed like any other.
 */
async function checkReservedKeys(actor: Actor, ops: ConfigOp[], namespace: string | null): Promise<void> {
  const issues: Issue[] = [];
  for (const [i, op] of ops.entries()) {
    const k = createdEntityKey(op);
    if (!k || !isTemplateKey(k)) continue;
    const ns = namespaceOf(k);
    if (ns === namespace) continue;
    if (actor.channel === "internal" && ns && await withReadSnapshot((tx) => one(tx, sql`
      SELECT 1 FROM template_install WHERE workspace_id = ${actor.principal.workspaceId} AND namespace = ${ns}`))) continue;
    issues.push({ path: ["operations", i, "key"], code: "reserved_namespace", message: `Keys starting "tpl." belong to installed templates. Use a key without it.` });
  }
  if (issues.length) throw validationError(issues);
}

async function insertVersion(tx: Tx, actor: Actor, id: Id, version: number, cs: ChangeSet, a: Analysis, kind: string,
  from: { origin: ProposalOrigin; recordsRead: Id[]; held: boolean }): Promise<void> {
  await tx.execute(sql`
    INSERT INTO config_proposal (id, version, workspace_id, proposer_id, channel, kind, summary, base_revision, hash, operations,
      risk, authorities, review, board_ids, new_private_owner, new_private_unowned, origin, records_read, held)
    VALUES (${id}, ${version}, ${actor.principal.workspaceId}, ${actor.principal.id}, ${actor.channel}, ${kind}, ${cs.summary ?? null},
      ${a.baseRevision}, ${proposalHash(a.baseRevision, cs.operations)}, ${JSON.stringify(cs.operations)}::jsonb, ${a.risk},
      ARRAY[${sql.join(a.authorities.map((x) => sql`${x}`), sql`, `)}]::text[], ${JSON.stringify(a.review)}::jsonb,
      ARRAY[${sql.join(a.touch.boardIds.map((x) => sql`${x}`), sql`, `)}]::uuid[],
      ARRAY[${sql.join(a.touch.newPrivateOwners.map((x) => sql`${x}`), sql`, `)}]::uuid[], ${a.touch.newPrivateUnowned},
      ${from.origin}, ARRAY[${sql.join(from.recordsRead.map((x) => sql`${x}`), sql`, `)}]::uuid[], ${from.held})`);
}

interface ProposalRow {
  id: Id; version: number; workspace_id: Id; proposer_id: Id; proposer_name: string; proposer_kind: string; channel: string; kind: string;
  summary: string | null; base_revision: string; hash: string; operations: ConfigOp[]; risk: Risk; authorities: Authority[];
  review: Review; board_ids: Id[]; new_private_owner: Id[]; new_private_unowned: boolean; status: string;
  applied_revision: string | null; last_error: ProposalView["lastError"]; created_at: unknown;
  origin: ProposalOrigin; records_read: Id[]; held: boolean;
}

const selectProposal = sql`
  SELECT cp.*, p.name AS proposer_name, p.kind AS proposer_kind
  FROM config_proposal cp JOIN principal p ON p.id = cp.proposer_id`;

/** Latest version of a proposal (or a given one). */
async function loadRow(tx: Tx, actor: Actor, id: Id, version?: number, lock = false): Promise<ProposalRow | undefined> {
  return one<ProposalRow>(tx, sql`
    ${selectProposal}
    WHERE cp.id = ${id} AND cp.workspace_id = ${actor.principal.workspaceId}
      ${version !== undefined ? sql`AND cp.version = ${version}` : sql``}
    ORDER BY cp.version DESC LIMIT 1 ${lock ? sql`FOR UPDATE OF cp` : sql``}`);
}

/** Everyone who may not see it gets not_found. */
async function canSee(tx: Tx, actor: Actor, p: ProposalRow): Promise<boolean> {
  if (actor.principal.id === p.proposer_id) return true;
  if (p.held) return false; // An assistant draft nobody has sent for review yet is its proposer's alone.
  if (actor.principal.deactivatedAt) return false;
  const boards = p.board_ids.length
    ? await rows<{ id: Id; owner_id: Id; visibility: string }>(tx, sql`
        SELECT id, owner_id, visibility FROM board WHERE id = ANY(ARRAY[${sql.join(p.board_ids.map((b) => sql`${b}`), sql`, `)}]::uuid[])`)
    : [];
  const privateOwners = new Set(boards.filter((b) => b.visibility === "private").map((b) => b.owner_id));
  for (const o of p.new_private_owner) privateOwners.add(o);
  const isAdmin = actor.principal.kind === "member" && actor.principal.role === "admin";
  if (privateOwners.size) return [...privateOwners].every((o) => o === actor.principal.id);
  if (p.new_private_unowned) return isAdmin;
  if (isAdmin) return true;
  return boards.some((b) => b.owner_id === actor.principal.id);
}

/** The authorities a principal holds for this proposal right now. */
async function authoritiesOf(tx: Tx, principalId: Id, p: ProposalRow): Promise<Set<Authority>> {
  const who = await one<{ kind: string; role: string | null; active: boolean }>(tx, sql`
    SELECT kind, role, deactivated_at IS NULL AS active FROM principal WHERE id = ${principalId}`);
  const out = new Set<Authority>();
  if (!who?.active || who.kind !== "member") return out;
  if (who.role === "admin") out.add("admin");
  if (p.board_ids.length) {
    const boards = await rows<{ id: Id; owner_id: Id; visibility: string }>(tx, sql`
      SELECT id, owner_id, visibility FROM board WHERE id = ANY(ARRAY[${sql.join(p.board_ids.map((b) => sql`${b}`), sql`, `)}]::uuid[])`);
    for (const b of boards) {
      if (b.owner_id === principalId) { out.add(`owner:${b.id}`); out.add(`board:${b.id}`); }
      // `board:` is the owner's or an admin's, and never on a private board.
      else if (who.role === "admin" && b.visibility !== "private") out.add(`board:${b.id}`);
    }
  }
  return out;
}

interface ApprovalRow { approver_id: Id; approver: string; authorities: string[]; decided_at: unknown }

async function approvalsOf(tx: Tx, p: ProposalRow): Promise<ApprovalRow[]> {
  return rows<ApprovalRow>(tx, sql`
    SELECT a.approver_id, COALESCE(pr.email, pr.name) AS approver, a.authorities, a.decided_at
    FROM config_approval a JOIN principal pr ON pr.id = a.approver_id
    WHERE a.proposal_id = ${p.id} AND a.version = ${p.version} AND a.hash = ${p.hash} AND a.base_revision = ${p.base_revision}
    ORDER BY a.decided_at`);
}

/** Authorities covered by approvals whose approvers STILL hold them. */
async function coveredNow(tx: Tx, p: ProposalRow, approvals: ApprovalRow[]): Promise<Set<Authority>> {
  const covered = new Set<Authority>();
  for (const a of approvals) {
    const holds = await authoritiesOf(tx, a.approver_id, p);
    for (const x of a.authorities) if (holds.has(x as Authority)) covered.add(x as Authority);
  }
  return covered;
}

async function boardLabels(tx: Tx, ids: Id[]): Promise<Map<Id, string>> {
  if (!ids.length) return new Map();
  const r = await rows<{ id: Id; name: string }>(tx, sql`SELECT id, name FROM board WHERE id = ANY(ARRAY[${sql.join(ids.map((b) => sql`${b}`), sql`, `)}]::uuid[])`);
  return new Map(r.map((x) => [x.id, x.name]));
}

/**
 * Examples were sampled from records the PROPOSER could read then; every reader sees only those they can
 * read now, and none while a field rule hides the field. Collision samples are the proposer's alone, and
 * only while they can still read every record holding a value. Counts are shown to everyone who can see
 * the proposal.
 */
async function reviewFor(tx: Tx, actor: Actor, p: ProposalRow): Promise<Review> {
  if (!p.review.conversions.length) return p.review;
  const proposer = actor.principal.id === p.proposer_id;
  const scope = await loadAccessScope(tx, actor);
  const conversions: Review["conversions"] = [];
  for (const c of p.review.conversions) {
    const all = Object.values(c.report.examples).flat();
    const collisions = proposer ? c.report.uniqueCollisions : [];
    let readable = new Set<Id>();
    let collisionsShown = false;
    const t = all.length || collisions.length ? await one<{ id: Id }>(tx, sql`SELECT id FROM object_type WHERE workspace_id = ${p.workspace_id} AND key = ${c.report.objectType}`) : undefined;
    const defs = t ? await loadTypeDefs(tx, t.id) : null;
    const field = defs?.fields.find((f) => f.key === c.report.field);
    const hiddenField = !!field && scope.rules.hidden.has(field.id);
    if (defs && !hiddenField && all.length) {
      const ids = all.map((e) => e.recordId);
      const r = await rows<{ id: Id }>(tx, sql`
        SELECT vt.id FROM ${sql.identifier(defs.tableName)} vt
        WHERE vt.id = ANY(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]) AND ${recordReadPredicate(scope, defs, "vt")}`);
      readable = new Set(r.map((x) => x.id));
    }
    if (defs && field?.columnName && !hiddenField && collisions.length) {
      const r = await one<{ ok: boolean }>(tx, sql`
        SELECT NOT EXISTS (SELECT 1 FROM ${sql.identifier(defs.tableName)} vt
          WHERE vt.${sql.identifier(field.columnName)} IS NOT NULL AND NOT (${recordReadPredicate(scope, defs, "vt")})) AS ok`);
      collisionsShown = !!r?.ok;
    }
    const keep = (xs: ConversionReport["examples"]["converted"]) => xs.filter((e) => readable.has(e.recordId));
    const ex = c.report.examples;
    conversions.push({ index: c.index, report: {
      ...c.report, uniqueCollisions: collisionsShown ? collisions : [],
      examples: { converted: keep(ex.converted), lossy: keep(ex.lossy), failed: keep(ex.failed), restored: keep(ex.restored) },
    } });
  }
  return { ...p.review, conversions };
}

/**
 * Read as the PROPOSER; anyone else is shown only those they can open now, and a count of the rest, never
 * their ids or titles.
 */
async function recordsReadFor(tx: Tx, actor: Actor, p: ProposalRow): Promise<ProposalView["recordsRead"]> {
  const ids = p.records_read ?? [];
  if (!ids.length) return { shown: [], hidden: 0 };
  const shown = await readableRecordRefs(tx, await loadAccessScope(tx, actor), ids);
  return { shown, hidden: ids.length - shown.length };
}

async function toView(tx: Tx, actor: Actor, p: ProposalRow): Promise<ProposalView> {
  const approvals = await approvalsOf(tx, p);
  const covered = await coveredNow(tx, p, approvals);
  const mine = await authoritiesOf(tx, actor.principal.id, p);
  // An authority names its board only to a reader who can read that board.
  const readable = p.authorities.some((x) => x !== "admin") ? new Set((await loadAccessScope(tx, actor)).grants.keys()) : new Set<Id>();
  const names = new Map([...(await boardLabels(tx, p.board_ids))].filter(([id]) => readable.has(id)));
  const open = p.status === "open";
  const complete = p.authorities.every((x) => covered.has(x));
  const rev = Number((await one<{ r: string }>(tx, sql`SELECT config_revision::text AS r FROM workspace WHERE id = ${p.workspace_id}`))!.r);
  const current = rev === Number(p.base_revision);
  return {
    id: p.id, version: p.version, status: p.status, kind: p.kind, summary: p.summary,
    proposer: { id: p.proposer_id, name: p.proposer_name, kind: p.proposer_kind }, channel: p.channel,
    origin: p.origin, recordsRead: await recordsReadFor(tx, actor, p), held: p.held,
    baseRevision: Number(p.base_revision), hash: p.hash, risk: p.risk,
    authorities: p.authorities.map((x) => ({
      authority: x, satisfied: covered.has(x),
      label: x === "admin" ? "A manager" : x.startsWith("board:") ? `The owner of ${names.get(x.slice(6)) ?? "the board"} or a manager` : `The owner of ${names.get(x.slice(6)) ?? "the board"}`,
    })),
    review: await reviewFor(tx, actor, p), operations: p.operations,
    approvals: approvals.map((a) => ({ approverId: a.approver_id, approver: a.approver, authorities: a.authorities, at: toDate(a.decided_at)! })),
    appliedRevision: p.applied_revision === null ? null : Number(p.applied_revision),
    lastError: p.last_error, createdAt: toDate(p.created_at)!,
    stale: open && !current,
    youCan: {
      approve: open && current && actor.channel === "ui" && p.authorities.some((x) => mine.has(x) && !approvals.some((a) => a.approver_id === actor.principal.id)),
      apply: open && current && actor.principal.kind !== "agent" && (actor.channel === "ui" ? complete
        : !p.operations.some(isMachineForbidden) && !(await restoresOutsiderPolicy(tx, p.workspace_id, p.operations)).length
          && complete),
    },
  };
}

export async function getProposal(actor: Actor, id: Id): Promise<ProposalView> {
  return withReadSnapshot(async (tx) => {
    const p = await loadRow(tx, actor, id);
    if (!p || !(await canSee(tx, actor, p))) throw notFound("proposal");
    return toView(tx, actor, p);
  });
}

export async function listProposals(actor: Actor, opts: { status?: string; limit?: number } = {}): Promise<ProposalView[]> {
  return withReadSnapshot(async (tx) => {
    const list = await rows<ProposalRow>(tx, sql`
      ${selectProposal}
      WHERE cp.workspace_id = ${actor.principal.workspaceId}
        AND cp.version = (SELECT max(version) FROM config_proposal x WHERE x.id = cp.id)
        ${opts.status ? sql`AND cp.status = ${opts.status}` : sql``}
      ORDER BY cp.created_at DESC LIMIT ${Math.min(Math.max(opts.limit ?? 50, 1), 200)}`);
    const out: ProposalView[] = [];
    for (const p of list) if (await canSee(tx, actor, p)) out.push(await toView(tx, actor, p));
    return out;
  });
}

export interface WaitingChange { id: Id; summary: string; proposer: string; at: Date }

/**
 * Open change sets that need this person's yes and don't have it. Their own aren't news to them. Newest
 * first.
 */
export async function changesWaitingOn(tx: Tx, actor: Actor): Promise<WaitingChange[]> {
  if (actor.principal.kind !== "member") return [];
  const list = await rows<ProposalRow>(tx, sql`
    ${selectProposal}
    WHERE cp.workspace_id = ${actor.principal.workspaceId} AND cp.status = 'open' AND NOT cp.held AND cp.proposer_id <> ${actor.principal.id}
      AND cp.version = (SELECT max(version) FROM config_proposal x WHERE x.id = cp.id)
    ORDER BY cp.created_at DESC LIMIT 500`);
  const out: WaitingChange[] = [];
  for (const p of list) {
    const mine = await authoritiesOf(tx, actor.principal.id, p);
    if (!p.authorities.some((x) => mine.has(x)) || !(await canSee(tx, actor, p))) continue;
    const covered = await coveredNow(tx, p, await approvalsOf(tx, p));
    if (p.authorities.some((x) => mine.has(x) && !covered.has(x)))
      out.push({ id: p.id, summary: p.summary ?? "A change to the setup", proposer: p.proposer_name, at: toDate(p.created_at)! });
  }
  return out;
}

export async function approveProposal(actor: Actor, input: { proposalId: Id; version: number; hash: string }): Promise<ProposalView> {
  await withCommandTx(async (tx) => {
    const p = await loadRow(tx, actor, input.proposalId, input.version, true);
    if (!p || !(await canSee(tx, actor, p))) throw notFound("proposal");
    requireUiRecentAuth(actor);
    if (p.status !== "open") throw new DomainError("validation", `This proposal is ${p.status}.`);
    if (p.hash !== input.hash) throw new DomainError("validation", "This proposal changed since you looked at it. Review it again.");
    const rev = Number((await one<{ r: string }>(tx, sql`SELECT config_revision::text AS r FROM workspace WHERE id = ${p.workspace_id}`))!.r);
    if (rev !== Number(p.base_revision)) throw new DomainError("stale_proposal", "The configuration has changed since this was proposed. Rebase it, then review it again.", { currentRevision: rev });
    const mine = await authoritiesOf(tx, actor.principal.id, p);
    const grants = p.authorities.filter((x) => mine.has(x));
    if (!grants.length) throw new DomainError("forbidden", "You can't approve this change set.");
    await tx.execute(sql`
      INSERT INTO config_approval (proposal_id, version, hash, base_revision, approver_id, channel, authorities)
      VALUES (${p.id}, ${p.version}, ${p.hash}, ${p.base_revision}, ${actor.principal.id}, 'ui',
              ARRAY[${sql.join(grants.map((g) => sql`${g}`), sql`, `)}]::text[])
      ON CONFLICT (proposal_id, version, approver_id) DO UPDATE SET authorities = EXCLUDED.authorities, decided_at = now()`);
  });
  return getProposal(actor, input.proposalId);
}

/** From the app only (the person's own act, never a key or an agent). Idempotent. */
export async function sendProposal(actor: Actor, input: { proposalId: Id }): Promise<ProposalView> {
  await withCommandTx(async (tx) => {
    const p = await loadRow(tx, actor, input.proposalId, undefined, true);
    if (!p || !(await canSee(tx, actor, p))) throw notFound("proposal");
    if (actor.channel !== "ui" || p.proposer_id !== actor.principal.id) throw new DomainError("forbidden", "Only the person it was drafted for can send it for review, from the app.");
    if (!p.held) return;
    if (p.status !== "open") throw new DomainError("validation", `This proposal is ${p.status}.`);
    await tx.execute(sql`UPDATE config_proposal SET held = false WHERE id = ${p.id} AND version = ${p.version}`);
  });
  return getProposal(actor, input.proposalId);
}

export async function withdrawProposal(actor: Actor, input: { proposalId: Id }): Promise<void> {
  await withCommandTx(async (tx) => {
    const p = await loadRow(tx, actor, input.proposalId, undefined, true);
    if (!p || !(await canSee(tx, actor, p))) throw notFound("proposal");
    const mayWithdraw = p.proposer_id === actor.principal.id || (actor.channel === "ui" && (await authoritiesOf(tx, actor.principal.id, p)).size > 0);
    if (!mayWithdraw) throw new DomainError("forbidden", "Only its proposer or an approver can withdraw a proposal.");
    if (p.status !== "open") throw new DomainError("validation", `This proposal is ${p.status}.`);
    await tx.execute(sql`UPDATE config_proposal SET status = 'withdrawn' WHERE id = ${p.id} AND version = ${p.version}`);
    if (p.kind === "template") await (await import("@/lib/templates/settle")).settleTemplateProposal(tx, p.id, "withdrawn");
  });
}

export interface ApplyResult {
  revision: number; proposal: ProposalView; conversions: Array<{ index: number; report: ConversionReport }>;
  boardClients: BoardClientReport[];
}
export interface ApplyOptions {
  /**
   * Required, from the app, when the conversions are expected to block writers longer than the budget. The
   * blocking time acknowledged must cover the review's total.
   */
  maintenanceWindow?: { acknowledgedBlockingMs: number };
  /** Test seam: runs inside the apply transaction once every gate is held. */
  onGatesHeld?: () => Promise<void>;
}

export async function applyProposal(actor: Actor, input: { proposalId: Id; version: number }, opts: ApplyOptions = {}): Promise<ApplyResult> {
  // An agent never applies configuration, on any channel: what it drafts is applied by a person in the app.
  if (actor.principal.kind === "agent") throw new DomainError("forbidden", "An agent proposes configuration; a person applies it in the app.");
  // Never a read-scope key.
  if (isMachineChannel(actor.channel)) requireCapability(actor, "config.propose");
  let conversions: ApplyResult["conversions"] = [];
  let boardClients: BoardClientReport[] = [];
  let revision: number;
  await expandPending();
  try {
    revision = await withCommandTx(async (tx) => {
      const ws = actor.principal.workspaceId;
      const rev = await lockWorkspace(tx, ws);
      const p = await loadRow(tx, actor, input.proposalId, input.version, true);
      if (!p || !(await canSee(tx, actor, p))) throw notFound("proposal");
      if (p.status === "applied") return Number(p.applied_revision); // Idempotent by (id, version).
      if (p.status !== "open") throw new DomainError("validation", `This proposal is ${p.status}.`);
      // A machine never applies these, even ones people approved.
      if (isMachineChannel(actor.channel) && (p.operations.some(isMachineForbidden) || (await restoresOutsiderPolicy(tx, ws, p.operations)).length)) {
        throw new DomainError("forbidden", "Portal settings, client accounts and approval policies that ask clients or email addresses are changed by people in the app, never over an API or agent connection.");
      }
      if (rev !== Number(p.base_revision)) {
        throw new DomainError("stale_proposal", "The configuration has changed since this was proposed. Rebase it and approve it again.", { currentRevision: rev, baseRevision: Number(p.base_revision) });
      }
      if (proposalHash(Number(p.base_revision), p.operations) !== p.hash) throw new Error("proposal hash mismatch");

      const approvals = await approvalsOf(tx, p);
      const covered = await coveredNow(tx, p, approvals);
      const complete = p.authorities.every((x) => covered.has(x));
      if (actor.channel === "ui") {
        if (!complete && !startsOwnProject(actor, p)) throw new DomainError("forbidden", "This change set still needs approval.", { missing: p.authorities.filter((x) => !covered.has(x)) });
      } else if (!isMachineChannel(actor.channel) && actor.channel !== "internal") {
        throw new DomainError("forbidden", "That can't apply configuration.");
      } else if (!complete && !templateAutoApply(actor, p, await anyPrivate(tx, p.board_ids))) {
        throw new DomainError("forbidden", "An API connection can apply only a change set that people have approved in the app.");
      }
      const windowAck = actor.channel === "ui" && typeof opts.maintenanceWindow?.acknowledgedBlockingMs === "number"
        ? opts.maintenanceWindow.acknowledgedBlockingMs : null;
      const needWindow = (ms: number) => new DomainError("maintenance_window_required",
        `This change set's conversions are expected to block writes for about ${Math.max(1, Math.round(ms / 1000))} s, over the ${Math.round(CONVERSION_BUDGET.activationMs / 1000)} s budget. A person applies it from the app, acknowledging the maintenance window.`,
        { expectedBlockingMs: ms });
      if (p.review.requiresMaintenanceWindow && (windowAck === null || windowAck < p.review.expectedBlockingMs)) throw needWindow(p.review.expectedBlockingMs);

      // Who must approve, and the caps, are worked out again now: principals and data change without bumping
      // config_revision.
      const proposer = await loadActor(tx, p.proposer_id, { channel: p.channel as Actor["channel"] });
      const now = await analyse(tx, proposer, p.operations, { dryRun: false });
      const nowAuthorities = [...now.authorities].sort();
      if (nowAuthorities.join(",") !== [...p.authorities].sort().join(",")) {
        throw reReview("Who has to approve it has changed since it was proposed.", { approvedFrom: p.authorities, nowFrom: nowAuthorities });
      }
      // A template's set with nobody approving it must still be additive-safe now.
      if (!complete && actor.channel === "internal" && p.kind === "template") {
        if (now.risk !== "additive_safe") throw reReview("It is no longer additive-safe, so people approve it.", { risk: now.risk });
        if (await anyPrivate(tx, now.touch.boardIds)) throw reReview("It now touches a private board, so its owner approves it.", {});
      }
      const affected = affectedByNonConversions(now.opReviews);
      if (affected > MAX_AFFECTED_RECORDS) throw reReview(`It now affects ${affected} records, over the limit of ${MAX_AFFECTED_RECORDS}.`, { affected });
      // …and each conversion's impact, measured under the gate before it writes anything.
      const approvedConv = new Map(p.review.conversions.map((c) => [c.index, c.report]));
      let blockingSoFar = 0;
      const checkConversion = (index: number, r: ConversionReport) => {
        const was = approvedConv.get(index);
        if (!was || r.failed > was.failed || r.lossy > was.lossy) {
          throw reReview(`Converting ${r.objectType}.${r.field} would now clear ${r.failed} value(s) and lose detail in ${r.lossy}; the approved review said ${was?.failed ?? 0} and ${was?.lossy ?? 0}.`,
            { field: r.field, failed: r.failed, lossy: r.lossy, approvedFailed: was?.failed ?? 0, approvedLossy: was?.lossy ?? 0 });
        }
        blockingSoFar += r.expectedBlockingMs;
        if (blockingSoFar > CONVERSION_BUDGET.activationMs) {
          if (!p.review.requiresMaintenanceWindow) throw reReview("Its conversions now need a maintenance window, which the approved review didn't.", { expectedBlockingMs: blockingSoFar });
          if (windowAck === null || blockingSoFar > windowAck) throw needWindow(blockingSoFar);
        }
      };

      // By an approval that still counts.
      const counting: Array<{ id: Id; authorities: string[] }> = [];
      for (const a of approvals) {
        const holds = await authoritiesOf(tx, a.approver_id, p);
        const still = a.authorities.filter((x) => holds.has(x as Authority));
        if (still.length) counting.push({ id: a.approver_id, authorities: still });
      }
      const approver = counting.find((a) => a.authorities.includes("admin"))?.id ?? counting[0]?.id ?? null;
      const defaultOwnerId = approver ?? (actor.channel === "ui" && actor.principal.kind === "member" ? actor.principal.id : null);
      const system = await systemFor(tx, ws);
      const before = await loadModel(tx, ws);
      const exec = await executeOps(tx, p.operations, {
        mode: "apply", workspaceId: ws, system, proposer, defaultOwnerId,
        proposal: { id: p.id, version: p.version }, appliedBy: actor.principal.id, applier: actor, checkConversion,
      });
      if (opts.onGatesHeld) await opts.onGatesHeld();
      await syncIdentityMap(tx, ws); // Key → id, forever
      if (p.review.tasks) await createProjectTasks(tx, proposer, p.operations, p.review.tasks);
      const after: ConfigModel = await loadModel(tx, ws);
      const newRev = await keepRevision(tx, actor, p, { before, after });
      conversions = [...exec.conversions.entries()].map(([index, report]) => ({ index, report }));
      boardClients = [...exec.boardClients.values()];
      // The worker moves the staged history into record_event after this commits, outside the type gate.
      if (conversions.length) await enqueueJob(tx, "conversion.expand_history", { proposalId: p.id, version: p.version }, { idempotencyKey: `conversion.expand_history:${p.id}:${p.version}` });
      return newRev;
    });
  } catch (e0) {
    // The lock_timeout passed (a long read in progress): nothing was changed, and retrying is fine.
    const e = pgCode(e0) === "55P03"
      ? new DomainError("conversion_failed", "The board's table was busy (a long read was running), so nothing was changed. Try applying again in a moment.", { retryable: true })
      : e0;
    if (isDomainError(e)) await recordError(actor, input, e).catch(() => {});
    throw e;
  }
  return { revision, proposal: await getProposal(actor, input.proposalId), conversions, boardClients };
}

/**
 * The template engine applies its own change set unapproved only when it is additive-safe, holds nothing
 * forbidden to machines, and touches no existing private board.
 */
function templateAutoApply(actor: Actor, p: { kind: string; risk: Risk; operations: ConfigOp[] }, touchesPrivate: boolean): boolean {
  return actor.channel === "internal" && actor.principal.kind === "automation" && p.kind === "template"
    && p.risk === "additive_safe" && !p.operations.some(isMachineForbidden) && !touchesPrivate;
}

/**
 * A member starts a project of their own unapproved, and owns it. Only what the New project sheet composed
 * (`kind`, set on the server), only its proposer, and only while they may create boards. A client is a
 * manager's to name.
 */
function startsOwnProject(actor: Actor, p: { kind: string; proposer_id: Id; operations: ConfigOp[] }): boolean {
  return actor.channel === "ui" && actor.principal.kind === "member" && p.kind === "project" && p.proposer_id === actor.principal.id
    && capabilitiesOf(actor).has("boards.create") && !p.operations.some(isMachineForbidden);
}

async function anyPrivate(tx: Tx, boardIds: Id[]): Promise<boolean> {
  if (!boardIds.length) return false;
  return !!(await one(tx, sql`SELECT 1 FROM board WHERE visibility = 'private' AND id = ANY(ARRAY[${sql.join(boardIds.map((b) => sql`${b}`), sql`, `)}]::uuid[])`));
}

/** Nothing was changed. */
function reReview(why: string, details: Record<string, unknown>): DomainError {
  return new DomainError("review_required", `${why} Re-review required: rebase the proposal and approve it again.`, details);
}

/**
 * Never blocks a change set: rollback reads the staged rows directly, so a row that can't be expanded is
 * logged.
 */
async function expandPending(): Promise<void> {
  await expandConversionHistory().catch((e) => logError("[work] conversion history expansion failed; retried on the next change set", e));
}

async function recordError(actor: Actor, input: { proposalId: Id; version: number }, e: DomainError): Promise<void> {
  // Everyone who can see the proposal reads last_error: keep counts, never value samples.
  const { collisions: _values, ...details } = e.details ?? {};
  await withCommandTx((tx) => tx.execute(sql`
    UPDATE config_proposal SET last_error = ${JSON.stringify({ code: e.code, message: e.message, details: e.details ? details : null })}::jsonb
    WHERE id = ${input.proposalId} AND version = ${input.version} AND workspace_id = ${actor.principal.workspaceId} AND status = 'open'`));
}

export async function applyNow(actor: Actor, changeSet: unknown, opts: ApplyOptions = {}): Promise<ApplyResult> {
  const p = await proposeChanges(actor, changeSet);
  const approved = await approveProposal(actor, { proposalId: p.id, version: p.version, hash: p.hash });
  if (!approved.youCan.apply) {
    const missing = approved.authorities.filter((a) => !a.satisfied).map((a) => a.label).join(", ");
    throw new DomainError("forbidden", `Saved as a proposal; it still needs approval from ${missing}.`, { proposalId: p.id });
  }
  return applyProposal(actor, { proposalId: p.id, version: p.version }, opts);
}

/** Approvals never carry over. */
export async function rebaseProposal(actor: Actor, input: { proposalId: Id }): Promise<ProposalView> {
  const p = await withReadSnapshot(async (tx) => {
    const row = await loadRow(tx, actor, input.proposalId);
    if (!row || !(await canSee(tx, actor, row))) throw notFound("proposal");
    return row;
  });
  if (p.status !== "open") throw new DomainError("validation", `This proposal is ${p.status}.`);
  const proposer = await withReadSnapshot((tx) => loadActor(tx, p.proposer_id, { channel: p.channel as Actor["channel"] }));
  const cs: ChangeSet = { summary: p.summary ?? undefined, operations: p.operations };
  const a = await preview(proposer, cs);
  if (p.review.tasks) {
    a.review.tasks = p.review.tasks;
    a.review.changes.push(...p.review.changes.filter((c) => c.entity === "task"));
  }
  // Records and authority can change without advancing the configuration. Samples are excluded: they depend
  // on the reader's access.
  const impact = (r: Review) => canonicalJson({
    ops: r.ops, window: r.requiresMaintenanceWindow,
    conversions: r.conversions.map(({ index, report: { examples, uniqueCollisions, ...counts } }) => ({ index, ...counts })),
  });
  if (a.baseRevision === Number(p.base_revision) && impact(a.review) === impact(p.review)
    && canonicalJson(a.authorities) === canonicalJson(p.authorities)) return getProposal(actor, p.id);
  await withCommandTx(async (tx) => {
    const cur = await loadRow(tx, actor, p.id, undefined, true);
    if (!cur || cur.version !== p.version || cur.status !== "open") throw new DomainError("stale_proposal", "Someone else rebased or applied this proposal first.");
    await tx.execute(sql`UPDATE config_proposal SET status = 'superseded' WHERE id = ${p.id} AND version = ${p.version}`);
    await insertVersion(tx, proposer, p.id, p.version + 1, cs, a, p.kind, { origin: p.origin, recordsRead: p.records_read, held: p.held });
  });
  return getProposal(actor, p.id);
}

export interface RevisionView {
  revision: number; baseRevision: number; proposalId: Id; proposalVersion: number; appliedBy: string; channel: string; appliedAt: Date; changes: number;
  /** Null while a field rule hides anything from this reader (the line might name it). */
  what: string | null;
  /**
   * Nothing of a board this reader can't read, and a field (or a form asking one) they can't see is never
   * named.
   */
  portal: string[];
  /** In words, or null when it may be undone from the history. */
  cantUndo: string | null;
}

/** Oldest first (./rollback.ts undoFromHistory). */
export async function historyOps(tx: Tx, ws: Id): Promise<Array<{ revision: number; operations: ConfigOp[] }>> {
  const r = await rows<{ revision: string; operations: ConfigOp[] }>(tx, sql`
    SELECT revision::text, jsonb_agg(o.v ORDER BY o.i) AS operations FROM config_revision, jsonb_array_elements(operations) WITH ORDINALITY AS o(v, i)
    WHERE workspace_id = ${ws} AND o.v->>'op' ~ ${HISTORY_OPS} GROUP BY config_revision.revision ORDER BY config_revision.revision`);
  return r.map((x) => ({ revision: Number(x.revision), operations: x.operations }));
}

export async function listRevisions(actor: Actor, opts: { limit?: number } = {}): Promise<RevisionView[]> {
  requireCapability(actor, "config.propose");
  return withReadSnapshot(async (tx) => {
    const list = await rows<Record<string, unknown>>(tx, sql`
      SELECT r.revision::text, r.base_revision::text, r.proposal_id, r.proposal_version, COALESCE(NULLIF(p.name, ''), p.email, p.key) AS applied_by,
             r.channel, r.applied_at, jsonb_array_length(r.operations) AS changes, cp.board_ids, cp.new_private_owner, cp.proposer_id,
             cp.new_private_unowned, COALESCE(cp.summary, cp.review->'changes'->0->>'text') AS what,
             (SELECT COALESCE(jsonb_agg(c), '[]'::jsonb) FROM jsonb_array_elements(COALESCE(cp.review -> 'changes', '[]'::jsonb)) c
              WHERE c ->> 'entity' = 'portal') AS portal
      FROM config_revision r JOIN principal p ON p.id = r.applied_by
      JOIN config_proposal cp ON cp.id = r.proposal_id AND cp.version = r.proposal_version
      WHERE r.workspace_id = ${actor.principal.workspaceId} ORDER BY r.revision DESC LIMIT ${Math.min(Math.max(opts.limit ?? 50, 1), 200)}`);
    const out: RevisionView[] = [];
    const portalLines = portalLinesFor(tx, actor);
    const hides = (await loadAccessScope(tx, actor)).rules.hidden.size > 0;
    const history = await historyOps(tx, actor.principal.workspaceId);
    for (const r of list) {
      const visible = await canSee(tx, actor, {
        proposer_id: r.proposer_id, board_ids: r.board_ids, new_private_owner: r.new_private_owner, new_private_unowned: r.new_private_unowned,
      } as ProposalRow);
      if (!visible) continue;
      out.push({
        revision: Number(r.revision), baseRevision: Number(r.base_revision), proposalId: r.proposal_id as Id, proposalVersion: r.proposal_version as number,
        appliedBy: r.applied_by as string, channel: r.channel as string, appliedAt: toDate(r.applied_at)!, changes: r.changes as number, what: hides ? null : r.what as string | null,
        portal: await portalLines(r.portal as Change[]), cantUndo: undoFromHistory(history, Number(r.revision)).why,
      });
    }
    return out;
  });
}

/**
 * A board the reader can't read says nothing; a line naming a field they can't see says what changed
 * without it.
 */
function portalLinesFor(tx: Tx, actor: Actor): (changes: Change[]) => Promise<string[]> {
  let scope: Awaited<ReturnType<typeof loadAccessScope>> | null = null;
  const hiddenOf = new Map<Id, { name: string; keys: Set<string>; forms: Map<string, string[]> }>();
  const board = async (id: Id) => {
    let b = hiddenOf.get(id);
    if (b) return b;
    const hidden = [...scope!.rules.hidden.keys()];
    const keys = hidden.length ? (await rows<{ key: string }>(tx, sql`
      SELECT f.key FROM field f JOIN board b ON b.object_type_id = f.object_type_id
      WHERE b.id = ${id} AND f.id = ANY(ARRAY[${sql.join(hidden.map((x) => sql`${x}`), sql`, `)}]::uuid[])`)).map((x) => x.key) : [];
    const forms = await rows<{ key: string; fields: string[] | null }>(tx, sql`
      SELECT key, ARRAY(SELECT jsonb_array_elements_text(COALESCE(definition -> 'form' -> 'fields', '[]'::jsonb))) AS fields
      FROM board_view WHERE board_id = ${id} AND owner_id IS NULL AND kind = 'form'`);
    b = { name: scope!.grants.get(id) ? (await boardLabels(tx, [id])).get(id) ?? "" : "", keys: new Set(keys), forms: new Map(forms.map((f) => [f.key, f.fields ?? []])) };
    hiddenOf.set(id, b);
    return b;
  };
  return async (changes) => {
    if (!changes.length) return [];
    scope ??= await loadAccessScope(tx, actor);
    const out: string[] = [];
    for (const c of changes) {
      if (!scope.grants.has(c.id)) continue;
      const b = await board(c.id);
      const named = (xs: unknown) => (Array.isArray(xs) ? xs : xs ? [xs] : []) as string[];
      const fields = c.props?.fields ? [...named(c.props.fields.from), ...named(c.props.fields.to)] : [];
      const forms = c.props?.requestForm ? [...named(c.props.requestForm.from), ...named(c.props.requestForm.to)] : [];
      if (fields.some((k) => b.keys.has(k))) out.push(`Change which fields clients of board ${b.name} see`);
      else if (forms.some((k) => (b.forms.get(k) ?? []).some((f) => b.keys.has(f)))) out.push(`Change the form clients of board ${b.name} raise requests through`);
      else out.push(c.text);
    }
    return out;
  };
}

/** Not found for anyone who may not see it. */
export async function visibleRevision(tx: Tx, actor: Actor, revision: number): Promise<{ before: ConfigModel; after: ConfigModel; appliedBy: Id }> {
  const r = Number.isSafeInteger(revision) ? await one<ProposalRow & { before: ConfigModel; after: ConfigModel; applied_by: Id }>(tx, sql`
    SELECT cp.*, r.snapshot_before AS before, r.snapshot_after AS after, r.applied_by
    FROM config_revision r JOIN config_proposal cp ON cp.id = r.proposal_id AND cp.version = r.proposal_version
    WHERE r.workspace_id = ${actor.principal.workspaceId} AND r.revision = ${revision}`) : undefined;
  if (!r || !(await canSee(tx, actor, r))) throw notFound("change");
  return { before: r.before, after: r.after, appliedBy: r.applied_by };
}

/**
 * Archived entities are restored rather than recreated; conversions are reversed where nobody has edited
 * the record since (later edits are kept and counted in the review).
 */
export async function proposeRollback(actor: Actor, input: { toRevision: number }): Promise<ProposalView> {
  requireCapability(actor, "config.propose");
  const ops = await withReadSnapshot(async (tx) => {
    const ws = actor.principal.workspaceId;
    const snap = await one<{ s: ConfigModel }>(tx, sql`
      SELECT s FROM (
        SELECT snapshot_after AS s, 0 AS pref, revision FROM config_revision WHERE workspace_id = ${ws} AND revision = ${input.toRevision}
        UNION ALL
        SELECT snapshot_before AS s, 1 AS pref, revision FROM config_revision WHERE workspace_id = ${ws} AND base_revision = ${input.toRevision}
      ) x ORDER BY pref, revision LIMIT 1`);
    if (!snap) throw new DomainError("validation", `There's no stored configuration for revision ${input.toRevision}.`);
    const current = await loadModel(tx, ws);
    return rollbackOps(current, snap.s);
  });
  if (!ops.length) throw new DomainError("validation", `The configuration already matches revision ${input.toRevision}.`);
  return proposeChanges(actor, { operations: ops, summary: `Roll back to revision ${input.toRevision}` }, { kind: "rollback" });
}

export async function describeConfiguration(actor: Actor): Promise<{ revision: number; model: ConfigModel }> {
  return withReadSnapshot(async (tx) => {
    const ws = actor.principal.workspaceId;
    const revision = Number((await one<{ r: string }>(tx, sql`SELECT config_revision::text AS r FROM workspace WHERE id = ${ws}`))!.r);
    const model = await loadModel(tx, ws);
    // Left out as if they didn't exist.
    const r = new Resolver(tx, ws, actor);
    await r.init();
    const readable = new Set<string>();
    for (const b of model.boards) {
      try { await r.board(b.key, { archived: true }); readable.add(b.key); } catch { }
    }
    // A type kept only on private boards the caller can't read is left out too. A type with no board stays
    // listed.
    const hiddenTypes = new Set(model.types.filter((t) => {
      const bs = model.boards.filter((b) => b.objectType === t.key);
      return bs.some((b) => b.visibility === "private") && !bs.some((b) => readable.has(b.key));
    }).map((t) => t.key));
    // A field a field rule hides from the caller is left out like everything else they can't see.
    const scope = await loadAccessScope(tx, actor);
    // Nor does a board's card name one.
    const seen = (typeKey: string) => new Set(model.types.find((t) => t.key === typeKey)?.fields.filter((f) => !scope.rules.hidden.has(f.id)).map((f) => f.key));
    return { revision, model: {
      types: model.types.filter((t) => !hiddenTypes.has(t.key)).map((t) => ({
        ...t, fields: t.fields.filter((f) => !scope.rules.hidden.has(f.id)).map((f) => {
          const options = { ...f.options };
          if (options.targetBoardIds) options.targetBoardIds = options.targetBoardIds.filter((id) => scope.grants.has(id));
          if (options.sourceType && !model.types.some((source) => source.id === options.sourceType && !hiddenTypes.has(source.key))) delete options.sourceType;
          return { ...f, options };
        }),
      })),
      boards: model.boards.filter((b) => readable.has(b.key)).map((b) => (scope.rules.hidden.size && b.card ? { ...b, card: redactLayout(b.card, seen(b.objectType)) } : b))
        .map((b) => (b.client && !mayListClientAccounts(actor) ? { ...b, client: undefined } : b)),
      views: model.views.filter((v) => readable.has(v.board)),
    } };
  });
}
