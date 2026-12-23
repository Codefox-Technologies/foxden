import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { maskComputed } from "@/lib/core/computed/sources";
import { loadTypeDefs } from "@/lib/core/defs";
import { notFound } from "@/lib/core/errors";
import { loadRecords } from "@/lib/core/records/rows";
import type { Id } from "@/lib/core/types";
import { reachableTypes, readableRecordSql } from "@/lib/core/inbox/readable";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import type { GenerationSnapshot } from "./approvals";
import { shownSnapshot, snapshotContext, type ShownValue } from "./shown";

/**
 * An approval is visible exactly when its record is; otherwise `not_found`, the same as a missing id. The
 * snapshot shows only fields the reader can read on the record now.
 */

export interface ApprovalListItem {
  id: Id; recordId: Id; displayId: string; title: string; policy: string; state: string; generation: number;
  step: string | null; requestedAt: Date; dueAt: Date;
  /** When its policy reminds the approvers (`remindAfter`): from then on it is due soon. */
  remindAt: Date;
  /** Why it is listed: you're asked and haven't decided, or you requested it. */
  role: "approver" | "requester";
}

async function readable(tx: Tx, scope: AccessScope, typeId: Id, recordId: Id) {
  const defs = await loadTypeDefs(tx, typeId);
  const [rec] = await loadRecords(tx, defs, [recordId]);
  return rec && canReadRecord(scope, recordAccessView(defs, rec.row)) ? { defs, rec } : null;
}

/** `a` the approval, `st` the step. */
const askedOf = (me: Id, workspaceId: Id) => sql`
    FROM approval a
    JOIN approval_policy p ON p.id = a.policy_id
    JOIN approval_step st ON st.approval_id = a.id AND st.generation = a.generation AND st.state = 'active'
    JOIN approval_assignment s ON s.approval_id = a.id AND s.generation = a.generation AND s.ordinal = st.ordinal
                               AND s.principal_id = ${me} AND s.requested_at IS NOT NULL
    WHERE a.workspace_id = ${workspaceId} AND a.state = 'open'
      AND NOT EXISTS (SELECT 1 FROM approval_vote v WHERE v.approval_id = a.id AND v.generation = a.generation AND v.ordinal = st.ordinal
                        AND v.decision <> 'comment' AND (v.voter_id = ${me} OR COALESCE(v.on_behalf_of, v.voter_id) = COALESCE(s.delegated_from, ${me})))`;

/** All of them, where a list stops at its limit. */
export async function countMyApprovals(tx: Tx, actor: Actor): Promise<number> {
  const scope = await loadAccessScope(tx, actor);
  const types = await reachableTypes(tx, scope);
  return (await one<{ n: number }>(tx, sql`
    SELECT count(DISTINCT a.id)::int AS n ${askedOf(actor.principal.id, actor.principal.workspaceId)} AND ${readableRecordSql(scope, types, sql`a.record_id`)}`))!.n;
}

/**
 * Waiting on the actor first, then the actor's own requests, open before decided, so the limit never cuts
 * off a decision for something newer. `open`: no decided ones.
 */
export async function listMyApprovals(tx: Tx, actor: Actor, opts: { limit?: number; open?: boolean } = {}): Promise<ApprovalListItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const me = actor.principal.id;
  const raw = await rows<Record<string, unknown>>(tx, sql`
    SELECT * FROM (SELECT a.id, a.record_id, a.object_type_id, a.state, a.generation, a.created_at, a.due_at, a.remind_at, p.name AS policy,
           st.name AS step, 'approver' AS role ${askedOf(me, actor.principal.workspaceId)}
    UNION ALL
    SELECT a.id, a.record_id, a.object_type_id, a.state, a.generation, a.created_at, a.due_at, a.remind_at, p.name,
           (SELECT st.name FROM approval_step st WHERE st.approval_id = a.id AND st.generation = a.generation AND st.state = 'active'), 'requester'
    FROM approval a JOIN approval_policy p ON p.id = a.policy_id
    WHERE a.workspace_id = ${actor.principal.workspaceId} AND (a.requested_by = ${me} OR ${me}::uuid = ANY(a.requester_ids))
      ${opts.open ? sql`AND a.state = 'open'` : sql``}) mine
    ORDER BY role = 'approver' DESC, state = 'open' DESC, created_at DESC, id LIMIT ${limit * 2}`);
  const scope = await loadAccessScope(tx, actor);
  const out: ApprovalListItem[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const k = `${r.id}:${r.role}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const hit = await readable(tx, scope, r.object_type_id as Id, r.record_id as Id);
    if (!hit) continue;
    out.push({
      id: r.id as Id, recordId: r.record_id as Id, displayId: hit.rec.row.displayId, title: hit.rec.row.title, policy: r.policy as string,
      state: r.state as string, generation: Number(r.generation), step: (r.step as string | null) ?? null,
      requestedAt: toDate(r.created_at)!, dueAt: toDate(r.due_at)!, remindAt: toDate(r.remind_at)!, role: r.role as "approver" | "requester",
    });
    if (out.length >= limit) break;
  }
  return out;
}

export interface RecordDecision { id: Id; at: Date; name: string; client: boolean; decision: "approve" | "reject"; comment: string | null; policy: string }

export async function recordDecisions(tx: Tx, actor: Actor, recordId: Id): Promise<RecordDecision[]> {
  const [a] = await rows<{ object_type_id: Id }>(tx, sql`
    SELECT object_type_id FROM approval WHERE record_id = ${recordId} AND workspace_id = ${actor.principal.workspaceId} LIMIT 1`);
  if (!a || !(await readable(tx, await loadAccessScope(tx, actor), a.object_type_id, recordId))) return [];
  const votes = await rows<Record<string, unknown>>(tx, sql`
    SELECT v.id, v.created_at, v.decision, v.comment, COALESCE(p.name, v.voter_email) AS name, p.kind, ap.name AS policy
    FROM approval_vote v JOIN approval x ON x.id = v.approval_id JOIN approval_policy ap ON ap.id = x.policy_id
    LEFT JOIN principal p ON p.id = v.voter_id
    WHERE x.record_id = ${recordId} AND v.decision <> 'comment' ORDER BY v.created_at DESC, v.id DESC LIMIT 50`);
  return votes.map((v) => ({
    id: v.id as Id, at: toDate(v.created_at)!, name: v.name as string, client: v.kind === "client",
    decision: v.decision as "approve" | "reject", comment: (v.comment as string | null) ?? null, policy: v.policy as string,
  }));
}

/** By the file rows' own field. */
export async function visibleFiles<T extends { id: Id }>(tx: Tx, scope: AccessScope, files: T[]): Promise<T[]> {
  if (!scope.rules.hidden.size || !files.length) return files;
  const gone = new Set((await rows<{ id: Id }>(tx, sql`
    SELECT id FROM file WHERE id = ANY(ARRAY[${sql.join(files.map((f) => sql`${f.id}`), sql`, `)}]::uuid[])
      AND field_id = ANY(ARRAY[${sql.join([...scope.rules.hidden.keys()].map((f) => sql`${f}`), sql`, `)}]::uuid[])`)).map((r) => r.id));
  return files.filter((f) => !gone.has(f.id));
}

export interface ApprovalView {
  id: Id; recordId: Id; displayId: string; title: string; policy: string; state: string; generation: number; hash: string;
  /**
   * Narrowed to fields the reader can read now: `fields` as stored (ids, minor units), `shown` as a reader
   * sees them, in the type's column order.
   */
  snapshot: { title: string; fields: Record<string, unknown>; shown: ShownValue[]; files: GenerationSnapshot["files"] };
  /** Approvers: a principal (`principalId`), or an email approver (`email`, named by its address). */
  steps: Array<{ ordinal: number; key: string; name: string; state: string; min: number; ordering: string;
    approvers: Array<{ principalId: Id | null; email: string | null; name: string; kind: string; onBehalfOf: Id | null; requested: boolean; agent: boolean }> }>;
  /** All generations; `valid` only on the current one. */
  votes: Array<{ generation: number; ordinal: number; voterId: Id | null; voterEmail: string | null; voter: string; onBehalfOf: Id | null; decision: string;
    comment: string | null; channel: string; valid: boolean; at: Date; agent: boolean }>;
  /** What the reader may do now. */
  myTurn: { asked: boolean; kind: string | null };
  /** Live emailed links exist and the reader (its requester, or an admin) may revoke them. */
  canRevokeLinks: boolean;
  dueAt: Date; resolvedAt: Date | null; resolution: string | null;
  /** When its policy reminds the approvers; from then on it is due soon. */
  remindAt: Date;
}

export async function getApproval(tx: Tx, actor: Actor, approvalId: Id): Promise<ApprovalView> {
  if (!isUuid(approvalId)) throw notFound("approval");
  const [a] = await rows<Record<string, unknown>>(tx, sql`
    SELECT a.*, p.name AS policy FROM approval a JOIN approval_policy p ON p.id = a.policy_id
    WHERE a.id = ${approvalId} AND a.workspace_id = ${actor.principal.workspaceId}`);
  if (!a) throw notFound("approval");
  const scope = await loadAccessScope(tx, actor);
  const hit = await readable(tx, scope, a.object_type_id as Id, a.record_id as Id);
  if (!hit) throw notFound("approval");
  const gen = Number(a.generation);
  const [g] = await rows<{ hash: string; snapshot: GenerationSnapshot }>(tx, sql`
    SELECT hash, snapshot FROM approval_generation WHERE approval_id = ${approvalId} AND generation = ${gen}`);
  // Computed masking and field rules: only what the reader can read now.
  await maskComputed(tx, scope, hit.defs, [hit.rec]);
  const visible = new Set(Object.keys(hit.rec.row.values));
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(g!.snapshot.fields)) if (visible.has(k)) fields[k] = v;

  const steps = await rows<Record<string, unknown>>(tx, sql`
    SELECT ordinal, step_key, name, state, min_approvals, ordering FROM approval_step
    WHERE approval_id = ${approvalId} AND generation = ${gen} ORDER BY ordinal`);
  const asg = await rows<Record<string, unknown>>(tx, sql`
    SELECT s.ordinal, s.principal_id, s.email, COALESCE(p.name, s.email) AS name, p.kind AS principal_kind, s.kind, s.delegated_from, s.requested_at
    FROM approval_assignment s LEFT JOIN principal p ON p.id = s.principal_id
    WHERE s.approval_id = ${approvalId} AND s.generation = ${gen} ORDER BY s.ordinal, s.position, s.principal_id, s.email`);
  const votes = await rows<Record<string, unknown>>(tx, sql`
    SELECT v.generation, v.ordinal, v.voter_id, v.voter_email, COALESCE(p.name, v.voter_email) AS name, p.kind AS principal_kind, v.on_behalf_of, v.decision, v.comment, v.channel, v.created_at
    FROM approval_vote v LEFT JOIN principal p ON p.id = v.voter_id
    WHERE v.approval_id = ${approvalId} ORDER BY v.created_at, v.id`);
  const me = actor.principal.id;
  const open = a.state === "open";
  const active = steps.find((s) => s.state === "active");
  const mine = active && asg.find((x) => x.ordinal === active.ordinal && x.principal_id === me && x.requested_at);
  const requester = a.requested_by === me || (a.requester_ids as Id[]).includes(me) || actor.principal.role === "admin";
  const liveLinks = open && requester && (await rows(tx, sql`
    SELECT 1 FROM approval_link WHERE approval_id = ${approvalId} AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now() LIMIT 1`)).length > 0;
  const files = await visibleFiles(tx, scope, g!.snapshot.files);
  // People only for the fields they can read.
  const shown = shownSnapshot(hit.defs, fields, await snapshotContext(tx, actor.principal.workspaceId, hit.defs, fields, files, "directory"));
  return {
    id: approvalId, recordId: a.record_id as Id, displayId: hit.rec.row.displayId, title: hit.rec.row.title, policy: a.policy as string,
    state: a.state as string, generation: gen, hash: g!.hash,
    snapshot: { title: g!.snapshot.title, fields, shown, files },
    steps: steps.map((s) => ({
      ordinal: Number(s.ordinal), key: s.step_key as string, name: s.name as string, state: s.state as string, min: Number(s.min_approvals), ordering: s.ordering as string,
      approvers: asg.filter((x) => x.ordinal === s.ordinal).map((x) => ({
        principalId: (x.principal_id as Id | null) ?? null, email: (x.email as string | null) ?? null, name: x.name as string, kind: x.kind as string,
        onBehalfOf: (x.delegated_from as Id | null) ?? null, requested: !!x.requested_at, agent: x.principal_kind === "agent",
      })),
    })),
    votes: votes.map((v) => ({
      generation: Number(v.generation), ordinal: Number(v.ordinal), voterId: (v.voter_id as Id | null) ?? null, voterEmail: (v.voter_email as string | null) ?? null,
      voter: v.name as string, onBehalfOf: (v.on_behalf_of as Id | null) ?? null, decision: v.decision as string, comment: (v.comment as string | null) ?? null,
      channel: v.channel as string, valid: Number(v.generation) === gen, at: toDate(v.created_at)!, agent: v.principal_kind === "agent",
    })),
    myTurn: { asked: !!(open && mine), kind: mine ? (mine.kind as string) : null },
    canRevokeLinks: liveLinks,
    dueAt: toDate(a.due_at)!, remindAt: toDate(a.remind_at)!, resolvedAt: toDate(a.resolved_at), resolution: (a.resolution_reason as string | null) ?? null,
  };
}
