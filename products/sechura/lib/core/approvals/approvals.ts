import { createHash, randomBytes } from "node:crypto";
import { notificationPrefsOf } from "@/lib/core/preferences/store";
import { wantsNotice } from "@/lib/core/preferences/keys";
import { sql } from "drizzle-orm";
import { loadSystemPrincipal, systemActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { isMachineChannel } from "@/lib/access/capabilities";
import { assertCanWrite, canReadRecord, recordAccessView } from "@/lib/access/decision";
import { notifiable, principalCanRead } from "@/lib/core/card/access";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { DomainError, notFound } from "@/lib/core/errors";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import { loadRecords } from "@/lib/core/records/rows";
import type { Channel, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { queuePush } from "@/lib/push/queue";
import { approvalChanged, projectApprovalsOf } from "@/lib/portal/approvals";
import { lockProjections } from "@/lib/portal/lock";
import { emitTrigger, type ApprovalOutcome } from "@/lib/automations/contract";
import { offerWaitEvent } from "@/lib/automations/engine/waits";
import { conditionHolds } from "@/lib/automations/engine/conditions";
import {
  asksClients, durationMs, loadPolicyVersion, mailboxKey, normalizeAddress, policyByKey, relevantFieldsOf,
  type ApproverKind, type ApproverTarget, type ExternalTarget, type StoredPolicy,
} from "./policy";
import { clientApprovalBlock } from "./portal-gate";

/**
 * Lock order: the record's portal projection lock, then the RECORD row, then the approval row. Everything
 * here takes the approval row and never a record row after it.
 * Generations: a request snapshots the approval-relevant fields, title and file checksums. An edit to them
 * starts a new generation: steps restart and earlier votes no longer count. Re-checked at every decision,
 * since card attachments fire no hook.
 * A requested approver on the CURRENT generation of an OPEN approval may read the record; that is derived
 * from these rows, so resolution and a new generation revoke it in the same commit.
 * Resolution is ONE compare-and-set on `approval.state`.
 * External approvers (a client contact, or an email address) never get that grant, and an address is never
 * asked on a private board.
 * Separation of duties counts per IDENTITY: a principal is also known by its address.
 */

export interface ApprovalRow {
  id: Id; workspace_id: Id; record_id: Id; object_type_id: Id; policy_id: Id; policy_version: number;
  state: "open" | ApprovalOutcome; generation: number; requested_by: Id; requester_ids: Id[];
  run_id: Id | null; effect_id: string | null; causal_root: string | null; depth: number;
}

const conflict = (reason: string, m: string) => new DomainError("version_conflict", m, { reason });
const forbidden = (m: string) => new DomainError("forbidden", m);
const PEOPLE = new Set(["member", "guest"]);

export async function lockApproval(tx: Tx, id: Id): Promise<ApprovalRow | undefined> {
  if (!isUuid(id)) return undefined;
  // Advisory locks first, then rows: a write of the record takes this lock before its hook reaches the
  // approval row. An approval never changes its record.
  const r = await one<{ record_id: Id }>(tx, sql`SELECT record_id FROM approval WHERE id = ${id}`);
  if (!r) return undefined;
  await lockProjections(tx, [r.record_id]);
  return one<ApprovalRow>(tx, sql`SELECT * FROM approval WHERE id = ${id} FOR UPDATE`);
}

async function sys(tx: Tx, ws: Id): Promise<Actor> {
  return systemActor(await loadSystemPrincipal(tx, ws));
}

async function recordOf(tx: Tx, a: Pick<ApprovalRow, "object_type_id" | "record_id">): Promise<{ defs: ObjectTypeDef; row: RecordRow } | null> {
  const defs = await loadTypeDefs(tx, a.object_type_id);
  const [rec] = await loadRecords(tx, defs, [a.record_id]);
  return rec ? { defs, row: rec.row } : null;
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object" && !(v instanceof Date)) {
    return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v instanceof Date ? v.toISOString() : v ?? null);
}

export interface GenerationSnapshot {
  title: string;
  fields: Record<string, unknown>;
  files: Array<{ id: Id; name: string; sha256: string }>;
  summary: string;
  /** Keys the generation hash (never shown to readers). */
  salt?: string;
}

export async function display(tx: Tx, defs: ObjectTypeDef, key: string, v: unknown): Promise<string> {
  const f = defs.fields.find((x) => x.key === key)!;
  if (v === null || v === undefined || (Array.isArray(v) && !v.length)) return "—";
  const ids = (Array.isArray(v) ? v : [v]).map(String);
  if (f.options.choices) return ids.map((id) => f.options.choices!.find((c) => c.id === id)?.label ?? id).join(", ");
  if (f.type === "status") return ids.map((k) => defs.stages.get(f.id)?.find((s) => s.key === k)?.label ?? k).join(", ");
  if (f.type === "person" || f.type === "people") {
    const r = await rows<{ id: Id; name: string }>(tx, sql`SELECT id, name FROM principal WHERE id = ANY(${`{${ids.filter(isUuid).join(",")}}`}::uuid[])`);
    return ids.map((id) => r.find((x) => x.id === id)?.name ?? "someone").join(", ");
  }
  return Array.isArray(v) ? v.map(String).join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === false || v === "" || (Array.isArray(v) && !v.length);

/**
 * Read as System. The hash also covers the targets of relevant LINK fields and declared COMPUTED fields,
 * which are never stored in the snapshot (readers see it). Empty values are left out, so a field added to
 * the type later doesn't start a generation. A random `salt` keys the hash, so a visible hash is no oracle
 * for a value its reader can't see.
 */
export async function snapshotOf(tx: Tx, defs: ObjectTypeDef, row: RecordRow, policy: StoredPolicy, salt: string): Promise<{ snapshot: GenerationSnapshot; hash: string }> {
  const fields: Record<string, unknown> = {};
  const hashed: Record<string, unknown> = {};
  for (const f of relevantFieldsOf(defs, policy)) {
    if (fieldType(f.type).storage === "link") {
      const ids = (await rows<{ other: Id }>(tx, f.options.inverseOf
        ? sql`SELECT from_record AS other FROM record_link WHERE field_id = ${f.options.inverseOf} AND to_record = ${row.id}`
        : sql`SELECT to_record AS other FROM record_link WHERE field_id = ${f.id} AND from_record = ${row.id}`)).map((x) => x.other).sort();
      if (ids.length) hashed[f.key] = ids;
      continue;
    }
    const v = row.values[f.key] ?? null;
    if (!isComputed(f)) fields[f.key] = v;
    if (!isEmpty(v)) hashed[f.key] = v;
  }
  const files = await rows<{ id: Id; name: string; sha256: string }>(tx, sql`
    SELECT id, name, sha256 FROM file WHERE record_id = ${row.id} ORDER BY id`);
  const lines = [`${row.displayId} ${row.title}`];
  for (const k of Object.keys(fields)) lines.push(`${defs.fields.find((x) => x.key === k)!.name}: ${await display(tx, defs, k, fields[k])}`);
  for (const f of files) lines.push(`File: ${f.name} (sha256 ${f.sha256.slice(0, 12)}…)`);
  // Hashed only when set, so every hash taken before accounts existed is unchanged.
  const hash = createHash("sha256").update(salt).update(canonical({
    title: row.title, fields: hashed, files: files.map((f) => ({ id: f.id, sha256: f.sha256 })),
    ...(row.clientAccountId ? { account: row.clientAccountId } : {}),
  })).digest("hex");
  return { snapshot: { title: row.title, fields, files, summary: lines.join("\n"), salt }, hash };
}

async function insertGeneration(tx: Tx, a: ApprovalRow, policy: StoredPolicy, defs: ObjectTypeDef, row: RecordRow, reason: "started" | "edited", by: Id): Promise<void> {
  const { snapshot, hash } = await snapshotOf(tx, defs, row, policy, randomBytes(16).toString("hex"));
  await tx.execute(sql`
    INSERT INTO approval_generation (approval_id, generation, hash, snapshot, reason, created_by)
    VALUES (${a.id}, ${a.generation}, ${hash}, ${JSON.stringify(snapshot)}::jsonb, ${reason}, ${by})`);
  for (const [i, s] of policy.steps.entries()) {
    await tx.execute(sql`
      INSERT INTO approval_step (approval_id, generation, ordinal, step_key, name, state, min_approvals, ordering)
      VALUES (${a.id}, ${a.generation}, ${i}, ${s.key}, ${s.name}, 'pending', ${s.min}, ${s.ordering})`);
  }
  await activateFrom(tx, a, policy, defs, row, 0);
}

function requesterFieldIds(row: RecordRow, policy: StoredPolicy): Id[] {
  if (!policy.requesterField) return [];
  const v = row.values[policy.requesterField];
  return (Array.isArray(v) ? v : [v]).filter((x): x is Id => typeof x === "string");
}

/**
 * The caller holds the approval row lock. Votes on the old generation stop counting, and approvers asked
 * again are re-notified. Returns whether a new generation began.
 */
export async function syncGeneration(tx: Tx, a: ApprovalRow, by: Id, authors: Id[] = []): Promise<boolean> {
  if (a.state !== "open") return false;
  const rec = await recordOf(tx, a);
  if (!rec) return false;
  const policy = await loadPolicyVersion(tx, a.policy_id, a.policy_version);
  // Whoever the requester field names NOW is a requester too, for the rest of the request.
  const named = requesterFieldIds(rec.row, policy).filter((x) => !a.requester_ids.includes(x));
  if (named.length) {
    a.requester_ids = [...a.requester_ids, ...named];
    await tx.execute(sql`UPDATE approval SET requester_ids = ${`{${a.requester_ids.join(",")}}`}::uuid[] WHERE id = ${a.id}`);
  }
  const cur = await one<{ hash: string; snapshot: GenerationSnapshot }>(tx, sql`
    SELECT hash, snapshot FROM approval_generation WHERE approval_id = ${a.id} AND generation = ${a.generation}`);
  const { hash, snapshot } = await snapshotOf(tx, rec.defs, rec.row, policy, cur?.snapshot.salt ?? "");
  if (cur?.hash === hash) return false;
  // Separation of duties: whoever made the new content (the editor, the humans behind an automation, a
  // file's uploader) may not approve it, for the rest of the request.
  const before = new Set((cur?.snapshot.files ?? []).map((f) => f.id));
  const added = snapshot.files.filter((f) => !before.has(f.id)).map((f) => f.id);
  const uploaders = added.length ? (await rows<{ uploaded_by: Id }>(tx, sql`
    SELECT DISTINCT uploaded_by FROM file WHERE id = ANY(${`{${added.join(",")}}`}::uuid[])`)).map((x) => x.uploaded_by) : [];
  const makers = [...new Set([...authors, ...uploaders])].filter((x) => !a.requester_ids.includes(x));
  if (makers.length) {
    a.requester_ids = [...a.requester_ids, ...makers];
    await tx.execute(sql`UPDATE approval SET requester_ids = ${`{${a.requester_ids.join(",")}}`}::uuid[] WHERE id = ${a.id}`);
  }
  a.generation += 1;
  await tx.execute(sql`UPDATE approval SET generation = ${a.generation} WHERE id = ${a.id}`);
  await clearAsks(tx, a); // Whoever still should be is asked again below.
  await insertGeneration(tx, a, policy, rec.defs, rec.row, "edited", by);
  return true;
}

/**
 * The human of the trigger event and the one at the root of the causal chain, so a cascade still names the
 * person who set it off.
 */
export async function humansBehindRun(tx: Tx, runId: Id): Promise<Id[]> {
  const out = new Set<Id>();
  const fromEvent = async (ev: Record<string, unknown> | null | undefined) => {
    if (!ev) return;
    if (ev.kind === "manual" && isUuid(ev.pressedBy)) out.add(ev.pressedBy as Id);
    if (typeof ev.recordEventId === "number" || typeof ev.recordEventId === "string") await fromRecordEvent(String(ev.recordEventId));
  };
  const fromRecordEvent = async (id: string) => {
    if (!/^\d{1,19}$/.test(id)) return;
    const e = await one<{ principal_id: Id; principal_kind: string }>(tx, sql`SELECT principal_id, principal_kind FROM record_event WHERE id = ${id}::bigint`);
    if (e && HUMAN_KINDS.has(e.principal_kind)) out.add(e.principal_id);
  };
  const r = await one<{ event: Record<string, unknown>; causal_root: string | null }>(tx, sql`SELECT event, causal_root FROM automation_run WHERE id = ${runId}`);
  if (!r) return [];
  await fromEvent(r.event);
  const root = r.causal_root ?? "";
  if (root.startsWith("record_event:")) await fromRecordEvent(root.slice("record_event:".length));
  else if (root.startsWith("manual:")) {
    const first = await one<{ event: Record<string, unknown> }>(tx, sql`SELECT event FROM automation_run WHERE causal_root = ${root} AND depth = 0 LIMIT 1`);
    await fromEvent(first?.event);
  } else if (root.startsWith("approval:")) {
    const ap = root.split(":")[1] ?? "";
    if (isUuid(ap)) {
      const x = await one<{ requester_ids: Id[] }>(tx, sql`SELECT requester_ids FROM approval WHERE id = ${ap}`);
      for (const id of x?.requester_ids ?? []) out.add(id);
    }
  }
  return [...out];
}
// A client who raised or changed the record through the portal is its maker.
const HUMAN_KINDS = new Set(["member", "guest", "agent", "client"]);

// One person can be a principal and a bare address, so both separation of duties and one-vote-per-step
// compare IDENTITY KEYS. An address is compared as the mailbox it reaches (no +tag, ASCII domain, Gmail's
// dots dropped), so an alias is the same person.

export const emailKey = (address: string): string => `email:${mailboxKey(address)}`;

async function identityKeys(tx: Tx, ids: Array<Id | null | undefined>, addresses: Array<string | null | undefined> = []): Promise<Set<string>> {
  const real = ids.filter((x): x is Id => typeof x === "string" && isUuid(x));
  const out = new Set<string>([...real, ...addresses.filter((x): x is string => !!x).map(emailKey)]);
  if (real.length) {
    for (const p of await rows<{ email: string }>(tx, sql`
      SELECT email FROM principal WHERE id = ANY(${`{${real.join(",")}}`}::uuid[]) AND email IS NOT NULL`)) out.add(emailKey(p.email));
  }
  return out;
}

/** Approve or reject on the current generation. */
async function votedElsewhere(tx: Tx, a: ApprovalRow, ordinal: number): Promise<Set<string>> {
  const r = await rows<{ voter_id: Id | null; on_behalf_of: Id | null; voter_email: string | null }>(tx, sql`
    SELECT voter_id, on_behalf_of, voter_email FROM approval_vote
    WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal <> ${ordinal} AND decision <> 'comment'`);
  return identityKeys(tx, r.flatMap((v) => [v.voter_id, v.on_behalf_of]), r.map((v) => v.voter_email));
}

async function resolveTargets(tx: Tx, a: ApprovalRow, defs: ObjectTypeDef, row: RecordRow, t: ApproverTarget): Promise<Id[]> {
  switch (t.by) {
    case "user": return [t.principal];
    case "team": return (await rows<{ id: Id }>(tx, sql`
      SELECT tm.principal_id AS id FROM team_member tm JOIN team te ON te.id = tm.team_id
      WHERE te.workspace_id = ${a.workspace_id} AND te.key = ${t.team} AND te.archived_at IS NULL ORDER BY tm.principal_id`)).map((x) => x.id);
    case "role": return (await rows<{ id: Id }>(tx, sql`
      SELECT id FROM principal WHERE workspace_id = ${a.workspace_id} AND kind = 'member' AND role = ${t.role} ORDER BY created_at, id`)).map((x) => x.id);
    case "person_field": {
      const v = row.values[t.field];
      return (Array.isArray(v) ? v : [v]).filter((x): x is Id => typeof x === "string");
    }
    case "linked_person_field": {
      const l = defs.fields.find((f) => f.key === t.link && !f.archivedAt);
      if (!l || fieldType(l.type).storage !== "link" || !l.options.targetObjectTypeId) return [];
      const edges = await rows<{ other: Id }>(tx, l.options.inverseOf
        ? sql`SELECT from_record AS other FROM record_link WHERE field_id = ${l.options.inverseOf} AND to_record = ${row.id}`
        : sql`SELECT to_record AS other FROM record_link WHERE field_id = ${l.id} AND from_record = ${row.id}`);
      const target = await loadTypeDefs(tx, l.options.targetObjectTypeId);
      const out: Id[] = [];
      for (const r of await loadRecords(tx, target, edges.map((e) => e.other))) {
        if (r.row.archivedAt) continue;
        const v = r.row.values[t.field];
        for (const x of Array.isArray(v) ? v : [v]) if (typeof x === "string") out.push(x);
      }
      return out;
    }
  }
}

/**
 * An active person (or an agent in agentVoters), never a requester, and without a valid vote on another
 * step of this generation. `blocked` also holds the keys already asked on the step, so one person is asked
 * once.
 */
async function eligible(tx: Tx, a: ApprovalRow, policy: StoredPolicy, pid: Id, blocked: Set<string>, gate: (pid: Id) => Promise<boolean>): Promise<boolean> {
  if (blocked.has(pid)) return false;
  const p = await one<{ kind: string; deactivated_at: unknown; workspace_id: Id; email: string | null }>(tx, sql`
    SELECT kind, deactivated_at, workspace_id, email FROM principal WHERE id = ${pid}`);
  if (!p || p.deactivated_at || p.workspace_id !== a.workspace_id) return false;
  if (p.email && blocked.has(emailKey(p.email))) return false;
  if (!(PEOPLE.has(p.kind) || (p.kind === "agent" && policy.agentVoters.includes(pid)))) return false;
  return gate(pid);
}

/**
 * Only while that account may approve the record (portal-gate.ts). Never a requester, never a contact with
 * a valid vote elsewhere.
 */
async function clientTargets(tx: Tx, a: ApprovalRow, defs: ObjectTypeDef, row: RecordRow, blocked: Set<string>): Promise<Id[]> {
  if (!row.clientAccountId || (await clientApprovalBlock(tx, defs, row))) return [];
  const r = await rows<{ id: Id; email: string }>(tx, sql`
    SELECT id, email FROM principal
    WHERE workspace_id = ${a.workspace_id} AND kind = 'client' AND client_account_id = ${row.clientAccountId} AND deactivated_at IS NULL
    ORDER BY created_at, id`);
  return r.filter((p) => !blocked.has(p.id) && !blocked.has(emailKey(p.email))).map((p) => p.id);
}

/** Written in the policy, never read from the record. */
function emailTargetOf(t: Extract<ExternalTarget, { by: "email" }>): string | null {
  return typeof t.address === "string" ? normalizeAddress(t.address) : null;
}

/**
 * On a PRIVATE board an approval asks only people who can already read the record: otherwise an admin's
 * policy edit, or any editor's request, would show it to people its owner never chose.
 */
async function readGate(tx: Tx, defs: ObjectTypeDef, row: RecordRow): Promise<(pid: Id) => Promise<boolean>> {
  if (!(await onPrivateBoard(tx, row))) return async () => true;
  return (pid) => principalCanRead(tx, defs, row, pid);
}

export async function onPrivateBoard(tx: Tx, row: Pick<RecordRow, "boardId">): Promise<boolean> {
  return (await one<{ visibility: string }>(tx, sql`SELECT visibility FROM board WHERE id = ${row.boardId}`))?.visibility === "private";
}

const RANK: Record<ApproverKind, number> = { required: 3, optional: 2, comment_only: 1 };

/**
 * The strongest kind wins; out-of-office delegates are added. An address that belongs to a principal
 * already asked is not asked again. Returns the new principals.
 */
async function assign(tx: Tx, a: ApprovalRow, policy: StoredPolicy, defs: ObjectTypeDef, row: RecordRow, ordinal: number,
  wanted: Array<{ target: ApproverTarget | ExternalTarget; kind: ApproverKind }>, source: "policy" | "escalation"): Promise<Id[]> {
  const elsewhere = await votedElsewhere(tx, a, ordinal);
  const gate = await readGate(tx, defs, row);
  const onStep = await rows<{ id: Id; principal_id: Id | null; email: string | null; kind: ApproverKind; delegated_from: Id | null }>(tx, sql`
    SELECT id, principal_id, email, kind, delegated_from FROM approval_assignment WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${ordinal}`);
  const existing = new Set(onStep.flatMap((x) => (x.principal_id ? [x.principal_id] : [])));
  // Requesters, anyone with a valid vote elsewhere, and whoever is already asked on this step, by id or
  // address.
  const blocked = new Set([
    ...(await identityKeys(tx, a.requester_ids)), ...elsewhere,
    ...(await identityKeys(tx, onStep.map((x) => x.principal_id), onStep.map((x) => x.email))),
  ]);
  // Principals first, then addresses not already someone picked or asked. Sequential asking follows the
  // policy's order.
  const found: Array<Array<{ pid: Id } | { address: string }>> = [];
  for (const w of wanted) {
    const out: Array<{ pid: Id }> = [];
    if (w.target.by !== "email") {
      const client = w.target.by === "client";
      for (const pid of client ? await clientTargets(tx, a, defs, row, blocked) : await resolveTargets(tx, a, defs, row, w.target as ApproverTarget)) {
        if (!isUuid(pid)) continue;
        if (existing.has(pid)) {
          // Asked again with a stronger kind: their own seat takes it.
          const seat = onStep.find((x) => x.principal_id === pid && !x.delegated_from);
          if (seat && RANK[w.kind] > RANK[seat.kind]) {
            await tx.execute(sql`UPDATE approval_assignment SET kind = ${w.kind} WHERE id = ${seat.id}`);
            seat.kind = w.kind;
          }
          continue;
        }
        if (!client && !(await eligible(tx, a, policy, pid, blocked, gate))) continue;
        out.push({ pid });
      }
    }
    found.push(out);
  }
  // Never on a private board: an address can't read it, and a policy is admin configuration.
  if (wanted.some((w) => w.target.by === "email") && !(await onPrivateBoard(tx, row))) {
    const pickedKeys = await identityKeys(tx, found.flat().map((x) => ("pid" in x ? x.pid : null)));
    for (const [i, w] of wanted.entries()) {
      if (w.target.by !== "email") continue;
      const address = emailTargetOf(w.target);
      if (address && !blocked.has(emailKey(address)) && !pickedKeys.has(emailKey(address))) found[i] = [{ address }];
    }
  }
  const picked = new Map<string, { pid: Id | null; address: string | null; kind: ApproverKind }>();
  for (const [i, w] of wanted.entries()) {
    for (const x of found[i]!) {
      const key = "pid" in x ? x.pid : emailKey(x.address);
      const k = picked.get(key);
      if (!k) picked.set(key, { pid: "pid" in x ? x.pid : null, address: "address" in x ? x.address : null, kind: w.kind });
      else if (RANK[w.kind] > RANK[k.kind]) k.kind = w.kind;
    }
  }
  let pos = Number((await one<{ n: number }>(tx, sql`
    SELECT COALESCE(max(position), -1) + 1 AS n FROM approval_assignment WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${ordinal}`))!.n);
  const added: Id[] = [];
  // A delegate who was picked directly keeps their own seat and is not seated twice.
  const direct = new Set([...picked.values()].flatMap((x) => (x.pid ? [x.pid] : [])));
  for (const { pid, address, kind } of picked.values()) {
    if (!pid) {
      await tx.execute(sql`
        INSERT INTO approval_assignment (id, approval_id, generation, ordinal, principal_id, email, kind, position, source)
        VALUES (${newId()}, ${a.id}, ${a.generation}, ${ordinal}, NULL, ${address}, ${kind}, ${pos}, ${source})`);
      pos++;
      continue;
    }
    await tx.execute(sql`
      INSERT INTO approval_assignment (id, approval_id, generation, ordinal, principal_id, kind, position, source)
      VALUES (${newId()}, ${a.id}, ${a.generation}, ${ordinal}, ${pid}, ${kind}, ${pos}, ${source})`);
    existing.add(pid);
    added.push(pid);
    // The delegate stands in too, only if THEY are eligible.
    const d = await one<{ delegate_id: Id }>(tx, sql`
      SELECT delegate_id FROM approval_delegation
      WHERE principal_id = ${pid} AND workspace_id = ${a.workspace_id} AND revoked_at IS NULL AND starts_at <= now() AND ends_at > now()
      ORDER BY created_at DESC LIMIT 1`);
    if (d && !existing.has(d.delegate_id) && !direct.has(d.delegate_id) && (await eligible(tx, a, policy, d.delegate_id, blocked, gate))) {
      await tx.execute(sql`
        INSERT INTO approval_assignment (id, approval_id, generation, ordinal, principal_id, kind, position, delegated_from, source)
        VALUES (${newId()}, ${a.id}, ${a.generation}, ${ordinal}, ${d.delegate_id}, ${kind}, ${pos}, ${pid}, 'delegation')`);
      existing.add(d.delegate_id);
      added.push(d.delegate_id);
    }
    pos++;
  }
  return added;
}

interface AssignmentRow { id: Id; principal_id: Id | null; email: string | null; kind: ApproverKind; position: number; delegated_from: Id | null; source: string; requested_at: unknown }
const ASSIGNMENT_COLS = sql.raw("id, principal_id, email, kind, position, delegated_from, source, requested_at");
/** Whom its vote counts as (a delegate's, its delegator). */
const identityOf = (x: Pick<AssignmentRow, "delegated_from" | "principal_id" | "email">): string => x.delegated_from ?? x.principal_id ?? emailKey(x.email!);
/** In SQL; must match identityOf. */
const VOTE_IDENTITY = sql.raw("COALESCE(on_behalf_of::text, voter_id::text, 'email:' || voter_email)");

/** The job mints the magic links when it sends, so a token never sits in the database or the job queue. */
async function askExternally(tx: Tx, a: ApprovalRow, assignmentIds: Id[], why: "ask" | "remind"): Promise<void> {
  if (!assignmentIds.length) return;
  const ext = await rows<{ id: Id }>(tx, sql`
    SELECT s.id FROM approval_assignment s LEFT JOIN principal p ON p.id = s.principal_id
    WHERE s.id = ANY(${`{${assignmentIds.join(",")}}`}::uuid[]) AND (s.email IS NOT NULL OR p.kind = 'client')`);
  for (const x of ext) {
    await enqueueJob(tx, "approval.external", { approvalId: a.id, assignmentId: x.id, why }, { idempotencyKey: `approval.external:${x.id}:${why}` });
  }
}

/**
 * Everyone (parallel), or (sequential) comment-only and escalation approvers plus the next voter once
 * nobody asked is still undecided.
 */
async function requestDue(tx: Tx, a: ApprovalRow, ordinal: number, why: "requested" | "re-requested" | "escalated"): Promise<Id[]> {
  const step = await one<{ ordering: string; name: string }>(tx, sql`
    SELECT ordering, name FROM approval_step WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${ordinal}`);
  const asg = await rows<AssignmentRow>(tx, sql`
    SELECT ${ASSIGNMENT_COLS} FROM approval_assignment
    WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${ordinal} ORDER BY position, delegated_from NULLS FIRST, principal_id, email`);
  const decided = await decidedIdentities(tx, a, ordinal);
  const identity = identityOf;
  let toAsk: AssignmentRow[];
  if (step!.ordering === "parallel") toAsk = asg.filter((x) => !x.requested_at);
  else {
    toAsk = asg.filter((x) => !x.requested_at && (x.kind === "comment_only" || x.source === "escalation"));
    const voters = asg.filter((x) => x.kind !== "comment_only" && x.source !== "escalation");
    const waiting = voters.some((x) => x.requested_at && !decided.has(identity(x)));
    if (!waiting) {
      const next = voters.find((x) => !x.requested_at && !decided.has(identity(x)));
      if (next) toAsk.push(...voters.filter((x) => !x.requested_at && x.position === next.position));
    }
  }
  if (!toAsk.length) return [];
  await tx.execute(sql`UPDATE approval_assignment SET requested_at = now() WHERE id = ANY(${`{${toAsk.map((x) => x.id).join(",")}}`}::uuid[])`);
  const policyName = (await one<{ name: string }>(tx, sql`SELECT name FROM approval_policy WHERE id = ${a.policy_id}`))!.name;
  const who = toAsk.flatMap((x) => (x.principal_id ? [x.principal_id] : []));
  const verb = why === "re-requested" ? "Approval needed again (the record changed)" : why === "escalated" ? "Approval escalated to you" : "Approval requested";
  // A client can't read on the staff path, and an address has no inbox.
  await notifyApproval(tx, a, who, `request:${a.generation}:${ordinal}`, `${verb}: ${policyName} (${step!.name})`);
  await askExternally(tx, a, toAsk.map((x) => x.id), "ask");
  return who;
}

/** Each voter, the delegator a delegate voted for, and their addresses. */
async function decidedIdentities(tx: Tx, a: ApprovalRow, ordinal: number): Promise<Set<string>> {
  const r = await rows<{ voter_id: Id | null; on_behalf_of: Id | null; voter_email: string | null }>(tx, sql`
    SELECT voter_id, on_behalf_of, voter_email FROM approval_vote
    WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${ordinal} AND decision <> 'comment'`);
  return identityKeys(tx, r.flatMap((v) => [v.voter_id, v.on_behalf_of]), r.map((v) => v.voter_email));
}

/** None left: approved. */
async function activateFrom(tx: Tx, a: ApprovalRow, policy: StoredPolicy, defs: ObjectTypeDef, row: RecordRow, ordinal: number): Promise<void> {
  for (let i = ordinal; i < policy.steps.length; i++) {
    const s = policy.steps[i]!;
    if (s.condition) {
      const holds = await conditionHolds(tx, await sys(tx, a.workspace_id), defs, row.id, s.condition, { actorKind: null, changedKeys: new Set(), changes: new Map(), stageChanges: [] });
      if (!holds) {
        await tx.execute(sql`UPDATE approval_step SET state = 'skipped', completed_at = now() WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${i}`);
        continue;
      }
    }
    await tx.execute(sql`UPDATE approval_step SET state = 'active', activated_at = now() WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${i}`);
    await assign(tx, a, policy, defs, row, i, s.approvers.map(({ kind, ...target }) => ({ target: target as ApproverTarget | ExternalTarget, kind })), "policy");
    // The minimum can never be reached: escalate now.
    const n = Number((await one<{ n: number }>(tx, sql`
      SELECT count(DISTINCT COALESCE(delegated_from::text, principal_id::text, 'email:' || email))::int AS n FROM approval_assignment
      WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${i} AND kind = 'required'`))!.n);
    if (n < s.min) await assign(tx, a, policy, defs, row, i, policy.escalateTo.map((target) => ({ target, kind: "required" as const })), "escalation");
    await requestDue(tx, a, i, a.generation > 1 ? "re-requested" : "requested");
    return;
  }
  await resolveApproval(tx, a, "approved", null, "no_step_applies");
}

async function evaluateStep(tx: Tx, a: ApprovalRow, ordinal: number, by: Id | null): Promise<void> {
  const v = await rows<{ who: string; decision: string; kind: ApproverKind }>(tx, sql`
    SELECT ${VOTE_IDENTITY} AS who, decision, assignment_kind AS kind FROM approval_vote
    WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${ordinal} AND decision <> 'comment'`);
  if (v.some((x) => x.kind === "required" && x.decision === "reject")) {
    await tx.execute(sql`UPDATE approval_step SET state = 'declined', completed_at = now() WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${ordinal}`);
    await resolveApproval(tx, a, "rejected", by, "required_rejection");
    return;
  }
  const step = (await one<{ min_approvals: number }>(tx, sql`
    SELECT min_approvals FROM approval_step WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${ordinal}`))!;
  const yes = new Set(v.filter((x) => x.kind === "required" && x.decision === "approve").map((x) => x.who));
  if (yes.size >= step.min_approvals) {
    await tx.execute(sql`UPDATE approval_step SET state = 'approved', completed_at = now() WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${ordinal}`);
    const policy = await loadPolicyVersion(tx, a.policy_id, a.policy_version);
    const rec = await recordOf(tx, a);
    if (!rec) return;
    await clearAsks(tx, a);
    if (ordinal + 1 >= policy.steps.length) await resolveApproval(tx, a, "approved", by, "quorum");
    else await activateFrom(tx, a, policy, rec.defs, rec.row, ordinal + 1);
    return;
  }
  await requestDue(tx, a, ordinal, "requested");
}

/**
 * The winner emits `approval.resolved` and tells the requesters; a loser changes nothing. Participant
 * access ends with this commit.
 */
export async function resolveApproval(tx: Tx, a: ApprovalRow, outcome: ApprovalOutcome, by: Id | null, reason: string): Promise<boolean> {
  const won = await one<{ id: Id }>(tx, sql`
    UPDATE approval SET state = ${outcome}, resolved_at = now(), resolved_by = ${by}, resolution_reason = ${reason}
    WHERE id = ${a.id} AND state = 'open' RETURNING id`);
  if (!won) return false;
  await clearAsks(tx, a);
  const rec = await recordOf(tx, a);
  a.state = outcome;
  const sourceEventId = `approval:${a.id}:resolved`;
  const actorKind = by ? ((await one<{ kind: string }>(tx, sql`SELECT kind FROM principal WHERE id = ${by}`))?.kind ?? "automation") : "automation";
  await emitTrigger(tx, {
    event: { kind: "approval.resolved", workspaceId: a.workspace_id, boardId: rec!.row.boardId, recordId: a.record_id, approvalId: a.id, generation: a.generation, outcome, sourceEventId },
    causalRootId: a.causal_root ?? sourceEventId,
    depth: a.causal_root ? a.depth + 1 : 0,
    actorKind: actorKind as never,
  });
  await offerWaitEvent(tx, { workspaceId: a.workspace_id, eventType: "approval.resolved", correlation: approvalCorrelation(a.id), payload: { approvalId: a.id, outcome, generation: a.generation } });
  const policyName = (await one<{ name: string }>(tx, sql`SELECT name FROM approval_policy WHERE id = ${a.policy_id}`))!.name;
  const label = { approved: "approved", rejected: "rejected", timed_out: "timed out", cancelled: "cancelled" }[outcome];
  // In their words: the vote that settled it carries the note.
  const vote = reason === "quorum" || reason === "required_rejection" ? await one<{ name: string; comment: string | null }>(tx, sql`
    SELECT COALESCE(p.name, v.voter_email) AS name, v.comment FROM approval_vote v LEFT JOIN principal p ON p.id = v.voter_id
    WHERE v.approval_id = ${a.id} AND v.generation = ${a.generation} AND v.decision = ${outcome === "approved" ? "approve" : "reject"}
    ORDER BY v.created_at DESC, v.id DESC LIMIT 1`) : undefined;
  const message = vote ? `${vote.name} ${label} it (${policyName})${vote.comment ? `: “${vote.comment}”` : "."}` : `Approval ${label}: ${policyName}`;
  // An emailed link's decision has no principal: never draw it as the requester's.
  const actorId = by ?? (vote ? (await loadSystemPrincipal(tx, a.workspace_id)).id : a.requested_by);
  await notifyApproval(tx, a, [...a.requester_ids, a.requested_by].filter((id) => id !== by), "resolved", message, actorId);
  return true;
}

export const approvalCorrelation = (approvalId: Id) => `approval:${approvalId}`;

/** Asks nobody can answer any more leave the bell. */
async function clearAsks(tx: Tx, a: ApprovalRow, who?: Id): Promise<void> {
  await tx.execute(sql`
    UPDATE notification SET archived_at = now(), read_at = COALESCE(read_at, now())
    WHERE recipient_id IN (SELECT principal_id FROM approval_assignment WHERE approval_id = ${a.id}) AND archived_at IS NULL AND approval_ref LIKE ${`approval:${a.id}:%`} AND approval_ref <> ${`approval:${a.id}:resolved`}
      ${who ? sql`AND recipient_id = ${who}` : sql``}`);
}

/**
 * One per recipient who can read the record NOW (the inbox re-checks on every read), unique per
 * (recipient, approval ref). Quotes the policy and step names and the decider's own note, never field
 * values.
 */
async function notifyApproval(tx: Tx, a: ApprovalRow, recipients: Id[], ref: string, message: string, actorId: Id = a.requested_by): Promise<void> {
  const rec = await recordOf(tx, a);
  if (!rec) return;
  const ev = await one<{ id: string }>(tx, sql`SELECT max(id)::text AS id FROM record_event WHERE record_id = ${a.record_id}`);
  if (!ev?.id) return;
  for (const rid of new Set(recipients)) {
    if (!(await notifiable(tx, rec.defs, rec.row, rid))) continue;
    // Unless they turned this kind off.
    if (!wantsNotice(await notificationPrefsOf(tx, rid), "approval", "inbox")) continue;
    const r = await rows(tx, sql`
      INSERT INTO notification (id, workspace_id, recipient_id, record_id, event_id, kind, message, actor_id, approval_ref)
      VALUES (${newId()}, ${a.workspace_id}, ${rid}, ${a.record_id}, ${ev.id}::bigint, 'approval', ${message}, ${actorId},
              ${`approval:${a.id}:${ref}`})
      ON CONFLICT (recipient_id, approval_ref) WHERE approval_ref IS NOT NULL DO NOTHING RETURNING id`);
    if (r.length) await queuePush(tx, rid, a.record_id);
  }
}

export interface RequestInput {
  recordId: Id;
  /** Policy key or id. */
  policy: string;
  /** An automation passes its trigger's human. */
  requesterIds?: Id[];
  /** Set by the request_approval effect adapter. */
  run?: { runId: Id; effectId: string };
  /**
   * Used only when the record sits on a PRIVATE board, whose owner approved that automation version and so
   * that policy version.
   */
  pinnedVersion?: number;
}

const CLIENT_BLOCK_MESSAGE: Record<NonNullable<Awaited<ReturnType<typeof clientApprovalBlock>>>, string> = {
  no_client_account: "This record has no client account, so no client can approve it.",
  client_cannot_see: "This record isn't shown to its client in the portal, so the client can't approve it.",
  client_approvals_off: "This board doesn't let clients approve in the portal.",
};

/** The actor must be able to change the record: requesting an approval lets the policy's approvers read it. */
export async function requestApproval(tx: Tx, actor: Actor, input: RequestInput): Promise<{ approvalId: Id; state: string }> {
  if (!isUuid(input.recordId)) throw notFound();
  const ws = actor.principal.workspaceId;
  const typeId = await typeOfRecord(tx, ws, input.recordId);
  if (!typeId) throw notFound();
  const defs = await loadTypeDefs(tx, typeId);
  const [rec] = await loadRecords(tx, defs, [input.recordId]);
  const scope = await loadAccessScope(tx, actor);
  if (!rec || !canReadRecord(scope, recordAccessView(defs, rec.row))) throw notFound();
  const view = recordAccessView(defs, rec.row);
  assertCanWrite(scope, "update", view, view);
  if (rec.row.archivedAt) throw new DomainError("validation", "This record is archived. Restore it first.");

  const pol = isUuid(input.policy)
    ? await one<{ id: Id; object_type_id: Id; current_version: number; archived: boolean; name: string }>(tx, sql`
        SELECT id, object_type_id, current_version, archived_at IS NOT NULL AS archived, name FROM approval_policy WHERE id = ${input.policy} AND workspace_id = ${ws}`)
    : await policyByKey(tx, ws, input.policy).catch(() => undefined);
  if (!pol || pol.archived) throw new DomainError("validation", "That approval policy doesn't exist.", { reason: "unknown_policy" });
  if (pol.object_type_id !== defs.id) throw new DomainError("validation", `${pol.name} is for a different type of record.`);
  // approval_open_uq is the backstop under a race.
  if (await one(tx, sql`SELECT 1 FROM approval WHERE record_id = ${rec.row.id} AND policy_id = ${pol.id} AND state = 'open'`))
    throw conflict("approval_open", `This record is already waiting on ${pol.name}.`);

  const pinned = input.pinnedVersion !== undefined && scope.boards.get(rec.row.boardId)?.visibility === "private";
  const version = pinned ? input.pinnedVersion! : pol.current_version;
  if (version > pol.current_version) throw new DomainError("validation", "That approval policy version doesn't exist.", { reason: "unknown_policy" });
  const policy = await loadPolicyVersion(tx, pol.id, version);
  // Refused now, not discovered later as an approval nobody can decide.
  if (asksClients(policy)) {
    const block = await clientApprovalBlock(tx, defs, rec.row);
    if (block) throw new DomainError("validation", CLIENT_BLOCK_MESSAGE[block], { reason: block });
  }
  const requesters = new Set<Id>(input.requesterIds ?? []);
  if (actor.principal.kind !== "automation") requesters.add(actor.principal.id);
  for (const x of requesterFieldIds(rec.row, policy)) requesters.add(x);
  let causal: { root: string | null; depth: number } = { root: null, depth: 0 };
  if (input.run) {
    const r = await one<{ causal_root: string; depth: number }>(tx, sql`SELECT causal_root, depth FROM automation_run WHERE id = ${input.run.runId}`);
    if (r) causal = { root: r.causal_root, depth: r.depth };
  }
  await lockProjections(tx, [rec.row.id]); // Before any approval row, as lockApproval.
  const now = Date.now();
  const at = (d: Parameters<typeof durationMs>[0]) => new Date(now + durationMs(d)).toISOString();
  const a: ApprovalRow = {
    id: newId(), workspace_id: ws, record_id: rec.row.id, object_type_id: defs.id, policy_id: pol.id, policy_version: version,
    state: "open", generation: 1, requested_by: actor.principal.id, requester_ids: [...requesters],
    run_id: input.run?.runId ?? null, effect_id: input.run?.effectId ?? null, causal_root: causal.root, depth: causal.depth,
  };
  await tx.execute(sql`
    INSERT INTO approval (id, workspace_id, record_id, object_type_id, policy_id, policy_version, state, generation, requested_by, requester_ids,
                          run_id, effect_id, causal_root, depth, remind_at, escalate_at, due_at)
    VALUES (${a.id}, ${ws}, ${a.record_id}, ${defs.id}, ${pol.id}, ${a.policy_version}, 'open', 1, ${a.requested_by},
            ${`{${a.requester_ids.join(",")}}`}::uuid[], ${a.run_id}, ${a.effect_id}, ${a.causal_root}, ${a.depth},
            ${at(policy.remindAfter)}::timestamptz, ${at(policy.escalateAfter)}::timestamptz, ${at(policy.timeout)}::timestamptz)`);
  for (const what of ["remind", "escalate", "timeout"] as const) {
    const d = what === "remind" ? policy.remindAfter : what === "escalate" ? policy.escalateAfter : policy.timeout;
    await enqueueJob(tx, "approval.timer", { approvalId: a.id, what }, { idempotencyKey: `approval.timer:${a.id}:${what}`, runAt: new Date(now + durationMs(d)) });
  }
  await insertGeneration(tx, a, policy, defs, rec.row, "started", actor.principal.id);
  await approvalChanged(tx, a.id);
  return { approvalId: a.id, state: a.state };
}

export type Decision = "approve" | "reject" | "comment";
export type DecideResult =
  | { status: "recorded"; approvalState: string; generation: number }
  /** Nothing was recorded: re-read and decide again. */
  | { status: "stale"; generation: number };

/**
 * The actor must hold a requested assignment on the ACTIVE step, name the CURRENT generation, and be
 * eligible (a delegate only if their delegator is too). A machine votes only as an agent in agentVoters.
 * Returns `stale` rather than throwing, so a new generation this call discovered commits.
 */
export async function decide(tx: Tx, actor: Actor, input: { approvalId: Id; generation: number; decision: Decision; comment?: string }): Promise<DecideResult> {
  const a = await lockApproval(tx, input.approvalId);
  if (!a || a.workspace_id !== actor.principal.workspaceId) throw notFound("approval");
  const rec = await recordOf(tx, a);
  if (!rec) throw notFound("approval");
  const scope = await loadAccessScope(tx, actor);
  if (!canReadRecord(scope, recordAccessView(rec.defs, rec.row))) throw notFound("approval");
  if (a.state !== "open") throw conflict("approval_closed", "This approval has already been decided.");
  const policy = await loadPolicyVersion(tx, a.policy_id, a.policy_version);
  if (isMachineChannel(actor.channel) && !policy.agentVoters.includes(actor.principal.id))
    throw forbidden("Approvals can't be decided over this connection.");
  return castVote(tx, a, { principalId: actor.principal.id, email: null, channel: actor.channel }, input);
}

/** `link`: an emailed magic link. */
export type VoterChannel = Channel | "link";
export interface Voter { principalId: Id | null; email: string | null; channel: VoterChannel }

/**
 * The caller has already admitted the approver (staff read check, portal gate, or a live link). Runs under
 * the approval's row lock; everything is counted by identity.
 */
export async function castVote(tx: Tx, a: ApprovalRow, voter: Voter, input: { generation: number; decision: Decision; comment?: string }): Promise<DecideResult> {
  if (a.state !== "open") throw conflict("approval_closed", "This approval has already been decided.");
  // A generation needs a principal as its maker, so an address that finds a change records System.
  const by = voter.principalId ?? (await loadSystemPrincipal(tx, a.workspace_id)).id;
  if (await syncGeneration(tx, a, by)) {
    await approvalChanged(tx, a.id);
    return { status: "stale", generation: a.generation };
  }
  if (input.generation !== a.generation) return { status: "stale", generation: a.generation };

  const step = await one<{ ordinal: number }>(tx, sql`
    SELECT ordinal FROM approval_step WHERE approval_id = ${a.id} AND generation = ${a.generation} AND state = 'active'`);
  const mine = step && await one<AssignmentRow>(tx, sql`
    SELECT ${ASSIGNMENT_COLS} FROM approval_assignment
    WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${step.ordinal} AND requested_at IS NOT NULL
      AND ${voter.principalId ? sql`principal_id = ${voter.principalId}` : sql`email = ${voter.email}`}`);
  if (!step || !mine) throw forbidden("You haven't been asked to decide this.");
  if (mine.kind === "comment_only" && input.decision !== "comment") throw forbidden("You're asked for comments only on this step.");
  const comment = input.comment?.trim() ? input.comment.trim().slice(0, 4000) : null;
  if (input.decision === "comment" && !comment) throw new DomainError("validation", "Write a comment.");
  if (input.decision !== "comment") {
    // On the CURRENT generation only.
    const me = await identityKeys(tx, [voter.principalId, mine.delegated_from], [voter.email]);
    const meets = (keys: Set<string>) => [...me].some((k) => keys.has(k));
    if (meets(await identityKeys(tx, a.requester_ids))) throw forbidden("A requester can't approve their own request.");
    if (meets(await votedElsewhere(tx, a, step.ordinal))) throw forbidden("You've already decided another step of this request.");
    if (meets(await decidedIdentities(tx, a, step.ordinal))) throw conflict("already_voted", "This step already has your decision.");
  }
  await tx.execute(sql`
    INSERT INTO approval_vote (id, approval_id, generation, ordinal, voter_id, voter_email, on_behalf_of, assignment_kind, decision, comment, channel, via_link)
    VALUES (${newId()}, ${a.id}, ${a.generation}, ${step.ordinal}, ${voter.principalId}, ${voter.principalId ? null : voter.email},
            ${input.decision === "comment" ? null : mine.delegated_from}, ${mine.kind}, ${input.decision}, ${comment}, ${voter.channel}, ${voter.channel === "link"})`);
  if (input.decision !== "comment") {
    if (voter.principalId) await clearAsks(tx, a, voter.principalId);
    // This approver's other links on the generation are dead, whichever way the vote came.
    await tx.execute(sql`
      UPDATE approval_link SET revoked_at = now()
      WHERE approval_id = ${a.id} AND generation = ${a.generation} AND used_at IS NULL AND revoked_at IS NULL
        AND ${mine.principal_id ? sql`principal_id = ${mine.principal_id}` : sql`email = ${mine.email}`}`);
    await evaluateStep(tx, a, step.ordinal, voter.principalId);
  }
  await approvalChanged(tx, a.id);
  return { status: "recorded", approvalState: a.state, generation: a.generation };
}

export async function runApprovalTimer(tx: Tx, approvalId: Id, what: "remind" | "escalate" | "timeout"): Promise<void> {
  const a = await lockApproval(tx, approvalId);
  if (!a || a.state !== "open") return;
  if (what === "timeout") {
    await resolveApproval(tx, a, "timed_out", null, "timeout");
    await approvalChanged(tx, a.id);
    return;
  }
  const step = await one<{ ordinal: number }>(tx, sql`
    SELECT ordinal FROM approval_step WHERE approval_id = ${a.id} AND generation = ${a.generation} AND state = 'active'`);
  if (!step) return;
  if (what === "remind") {
    const decided = await decidedIdentities(tx, a, step.ordinal);
    const asg = await rows<AssignmentRow>(tx, sql`
      SELECT ${ASSIGNMENT_COLS} FROM approval_assignment
      WHERE approval_id = ${a.id} AND generation = ${a.generation} AND ordinal = ${step.ordinal} AND requested_at IS NOT NULL AND kind <> 'comment_only'`);
    const idle = asg.filter((x) => !decided.has(identityOf(x)));
    const name = (await one<{ name: string }>(tx, sql`SELECT name FROM approval_policy WHERE id = ${a.policy_id}`))!.name;
    await notifyApproval(tx, a, idle.flatMap((x) => (x.principal_id ? [x.principal_id] : [])), `remind:${a.generation}`, `Reminder: approval waiting on you (${name})`);
    await askExternally(tx, a, idle.map((x) => x.id), "remind"); // A fresh pair of links by email
    await tx.execute(sql`UPDATE approval SET reminded_at = now() WHERE id = ${a.id}`);
    return;
  }
  const policy = await loadPolicyVersion(tx, a.policy_id, a.policy_version);
  const rec = await recordOf(tx, a);
  if (!rec) return;
  await assign(tx, a, policy, rec.defs, rec.row, step.ordinal, policy.escalateTo.map((target) => ({ target, kind: "required" as const })), "escalation");
  await requestDue(tx, a, step.ordinal, "escalated");
  await tx.execute(sql`UPDATE approval SET escalated_at = now() WHERE id = ${a.id}`);
  await approvalChanged(tx, a.id);
}

/**
 * Inside every record command's transaction, with the record row already locked. An archived record
 * cancels its open approvals; any other change to an open approval's snapshot starts a new generation.
 */
/** For an automation's write (`run:<id>`), the people behind its run. */
async function authorsOf(tx: Tx, change: { actor: Actor; causeRef?: string | null }): Promise<Id[]> {
  if (HUMAN_KINDS.has(change.actor.principal.kind)) return [change.actor.principal.id];
  const run = change.causeRef?.startsWith("run:") ? change.causeRef.slice(4) : null;
  return run && isUuid(run) ? humansBehindRun(tx, run) : [];
}

export async function approvalWriteHook(tx: Tx, change: { kind: string; record: RecordRow; actor: Actor; causeRef?: string | null }): Promise<void> {
  // A record's place in its board's order is not what an approval approves.
  if (change.kind === "commented" || change.kind === "comment_changed" || change.kind === "time_logged" || change.kind === "converted" || change.kind === "reordered") return;
  if (change.kind === "created") return; // nothing can have asked for its approval yet
  const open = await rows<{ id: Id }>(tx, sql`SELECT id FROM approval WHERE record_id = ${change.record.id} AND state = 'open' ORDER BY id`);
  for (const { id } of open) {
    const a = await lockApproval(tx, id);
    if (!a || a.state !== "open") continue;
    if (change.kind === "archived") await resolveApproval(tx, a, "cancelled", change.actor.principal.id, "record_archived");
    else await syncGeneration(tx, a, change.actor.principal.id, await authorsOf(tx, change));
  }
  // The projection ran before this hook, so the record's approval rows are projected again.
  if (open.length) await projectApprovalsOf(tx, [change.record.id]);
}
