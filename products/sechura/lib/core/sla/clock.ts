import { sql } from "drizzle-orm";
import type { BusinessCalendar } from "@codefox/shared/calendar/business-time.ts";
import { loadSystemPrincipal } from "@/lib/access/actor";
import { assertCanWrite } from "@/lib/access/decision";
import { emitTrigger, type TriggerEvent } from "@/lib/automations/contract";
import { oncePerSnapshot, one, rows, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { queuePush } from "@/lib/push/queue";
import { currentCalendarVersionId, loadCalendarVersion, ROUND_THE_CLOCK } from "../calendar/calendar";
import { notifiable } from "../card/access";
import { ident } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import { DomainError } from "../errors";
import { wantsNotice } from "../preferences/keys";
import { notificationPrefsOf } from "../preferences/store";
import { lockForWrite, type CommandContext } from "../records/commands";
import { registerWriteHook, type RecordChange } from "../records/hooks";
import { loadRecords } from "../records/rows";
import { rolesOf } from "../roles";
import type { Id, ObjectTypeDef, RecordRow, StageDef } from "../types";
import { livePolicies, loadPolicyVersion, policyRow, type PolicyVersion, type SlaDefinition, type SlaTarget } from "./policy";
import { reachedAt, type Segment } from "./timeline";

/**
 * One row per (record, policy), pinning the policy and calendar versions. Every transition runs under the
 * clock's row lock and ends in a compare-and-set on its version:
 * - a target met BEFORE or AT its deadline wins, and a later timer does nothing;
 * - a timer that fires first records the breach; a completion after that is met late;
 * - any transition that ends a pending target after its deadline records the breach itself (evidence = the
 * computed deadline), so a late timer can't lose it.
 * Lock order: record row, then clock rows. The timer path takes only the clock row, so the two can't
 * deadlock.
 */

export interface ClockRow {
  id: Id; workspaceId: Id; recordId: Id; objectTypeId: Id; policyId: Id; policyVersion: number;
  calendarVersionId: Id | null;
  state: "active" | "completed" | "stopped" | "cancelled";
  waitingStage: boolean; manualPause: boolean; pauseReason: string | null;
  startedAt: Date; startStageId: Id | null;
  response: TargetState | null;
  resolution: TargetState | null;
  version: number;
}
interface TargetState { state: "pending" | "met"; generation: number; epoch: Date; metAt: Date | null; dueAt: Date | null }

const TARGETS: SlaTarget[] = ["response", "resolution"];
export const BREACH = 1000;
/** A breach only strictly after the deadline: met AT the deadline is met. */
const actsAt = (due: Date, threshold: number) => (threshold >= BREACH ? new Date(due.getTime() + 1) : due);

function clockFrom(r: Record<string, unknown>): ClockRow {
  const target = (t: SlaTarget): TargetState | null => r[`${t}_state`] ? {
    state: r[`${t}_state`] as TargetState["state"], generation: Number(r[`${t}_generation`]), epoch: toDate(r[`${t}_epoch`])!,
    metAt: toDate(r[`${t}_met_at`]), dueAt: toDate(r[`${t}_due_at`]),
  } : null;
  return {
    id: r.id as Id, workspaceId: r.workspace_id as Id, recordId: r.record_id as Id, objectTypeId: r.object_type_id as Id,
    policyId: r.policy_id as Id, policyVersion: Number(r.policy_version), calendarVersionId: (r.calendar_version_id as Id | null) ?? null,
    state: r.state as ClockRow["state"], waitingStage: r.waiting_stage as boolean, manualPause: r.manual_pause as boolean,
    pauseReason: (r.pause_reason as string | null) ?? null, startedAt: toDate(r.started_at)!, startStageId: (r.start_stage_id as Id | null) ?? null,
    response: target("response"), resolution: target("resolution"), version: Number(r.version),
  };
}

export const isRunning = (c: Pick<ClockRow, "state" | "waitingStage" | "manualPause">) => c.state === "active" && !c.waitingStage && !c.manualPause;

async function lockClocks(tx: Tx, recordId: Id): Promise<ClockRow[]> {
  return (await rows<Record<string, unknown>>(tx, sql`SELECT * FROM sla_clock WHERE record_id = ${recordId} ORDER BY id FOR UPDATE`)).map(clockFrom);
}

async function segmentsOf(tx: Tx, clockId: Id): Promise<Segment[]> {
  const r = await rows<{ started_at: unknown; ended_at: unknown }>(tx, sql`
    SELECT started_at, ended_at FROM sla_segment WHERE clock_id = ${clockId} ORDER BY started_at, id`);
  return r.map((s) => ({ start: toDate(s.started_at)!, end: toDate(s.ended_at) }));
}

interface Ctx { pv: PolicyVersion; cal: BusinessCalendar }
async function contextOf(tx: Tx, c: ClockRow): Promise<Ctx> {
  return { pv: await loadPolicyVersion(tx, c.policyId, c.policyVersion), cal: await loadCalendarVersion(tx, c.calendarVersionId) };
}

/** 1000 = its deadline; null while paused short of it. */
export function thresholdAt(ctx: Ctx, segs: Segment[], t: SlaTarget, ts: TargetState, thousandths: number): Date | null {
  const target = ctx.pv.def[t]!.target;
  const cal = target.clock === "elapsed" ? ROUND_THE_CLOCK : ctx.cal;
  return reachedAt(cal, segs, ts.epoch, Math.round((target.minutes * 60_000 * thousandths) / 1000));
}

/** Null once the record's board is archived: its SLAs still record, and start and tell nothing. */
async function boardOf(tx: Tx, c: Pick<ClockRow, "objectTypeId" | "recordId">): Promise<Id | null> {
  const defs = await loadTypeDefs(tx, c.objectTypeId);
  const r = await one<{ board_id: Id }>(tx, sql`
    SELECT r.board_id FROM ${ident(defs.tableName)} r JOIN board b ON b.id = r.board_id AND b.archived_at IS NULL WHERE r.id = ${c.recordId}`);
  return r?.board_id ?? null;
}

async function emitSla(tx: Tx, c: ClockRow, kind: "sla.warning" | "sla.breached", t: SlaTarget, generation: number, threshold: number, sourceEventId: string): Promise<void> {
  const boardId = await boardOf(tx, c);
  if (!boardId) return;
  const event: TriggerEvent = { kind, workspaceId: c.workspaceId, boardId, recordId: c.recordId, clockId: c.id, policyId: c.policyId, target: t, threshold, sourceEventId };
  // A timer is a root event: nothing caused it in this chain.
  await emitTrigger(tx, { event, causalRootId: null, depth: 0, actorKind: "automation" });
  const tell: SlaTell = { clockId: c.id, target: t, generation, breached: kind === "sla.breached", sourceEventId };
  await enqueueJob(tx, "sla.tell", { ...tell }, { idempotencyKey: `sla.tell:${sourceEventId}`, runAt: new Date(Date.now() + TELL_AFTER_MS) });
}

/**
 * Automations on an SLA event get this long to tell somebody before its people are told anyway; and again,
 * while one is still at it.
 */
const TELL_AFTER_MS = 60_000;
export interface SlaTell { clockId: Id; target: SlaTarget; generation: number; breached: boolean; sourceEventId: string }

/**
 * The record's people and the board's owner hear once per target, unless an automation already told
 * somebody. An automation still running is waited for, unless a step of it waits by design: then it leaves
 * out whoever was told here.
 */
export async function tellSla(p: SlaTell): Promise<number> {
  return withCommandTx(async (tx) => {
    if (await one(tx, sql`
      SELECT 1 FROM automation_run r JOIN effect e ON e.run_id = r.id
      WHERE r.record_id = (SELECT record_id FROM sla_clock WHERE id = ${p.clockId}) AND r.source_event_id = ${p.sourceEventId} AND e.action_kind = 'notify' AND e.state NOT IN ('pending','failed') AND COALESCE((e.output->>'notified')::int, 1) > 0`)) return 0;
    const c = await one<{ workspace_id: Id; record_id: Id; object_type_id: Id; state: string; pending: boolean; policy: string }>(tx, sql`
      SELECT c.workspace_id, c.record_id, c.object_type_id, c.state, p.name AS policy,
             ${p.target === "response" ? sql`c.response_state = 'pending' AND c.response_generation` : sql`c.resolution_state = 'pending' AND c.resolution_generation`} = ${p.generation} AS pending
      FROM sla_clock c JOIN sla_policy p ON p.id = c.policy_id WHERE c.id = ${p.clockId}`);
    // A warning whose target was met in the meantime is no longer true; a breach stays one.
    if (!c || (!p.breached && (c.state !== "active" || !c.pending))) return 0;
    if (await one(tx, sql`
      SELECT 1 FROM automation a JOIN automation_dispatch d ON d.automation_id = a.id AND d.source_event_id = ${p.sourceEventId}
      JOIN automation_version v ON v.automation_id = a.id AND v.version = d.version LEFT JOIN automation_run r ON r.id = d.run_id
      WHERE a.workspace_id = ${c.workspace_id} AND jsonb_path_exists(v.definition, 'strict $.** ? (@.kind == "notify")')
        AND (r.state = 'running' OR (d.outcome = 'pending' AND NOT EXISTS (
          SELECT 1 FROM job_outbox j WHERE j.idempotency_key = 'automation.dispatch:' || a.id || ':' || d.source_event_id AND j.status = 'dead'))) LIMIT 1`)) {
      const now = Date.now();
      await enqueueJob(tx, "sla.tell", { ...p }, { idempotencyKey: `sla.tell:${p.sourceEventId}:after:${now}`, runAt: new Date(now + TELL_AFTER_MS) });
      return 0;
    }
    const defs = await loadTypeDefs(tx, c.object_type_id);
    const [rec] = await loadRecords(tx, defs, [c.record_id]);
    const anchor = await one<{ id: string | null }>(tx, sql`SELECT max(id)::text AS id FROM record_event WHERE record_id = ${c.record_id}`);
    if (!rec || !anchor?.id) return 0;
    const owner = await one<{ owner_id: Id }>(tx, sql`SELECT owner_id FROM board WHERE id = ${rec.row.boardId} AND archived_at IS NULL`);
    if (!owner) return 0; // Archived since
    const people = new Set([...rolesOf(defs).myWorkPeople.flatMap((f) => rec.row.values[f.key]), owner.owner_id].filter((x): x is Id => typeof x === "string"));
    const system = await loadSystemPrincipal(tx, c.workspace_id);
    const message = `SLA ${p.breached ? "missed" : "nearly due"}: ${p.target} (${c.policy}).`;
    let told = 0;
    for (const who of people) {
      if (!(await notifiable(tx, defs, rec.row, who)) || !wantsNotice(await notificationPrefsOf(tx, who), "automation", "inbox")) continue;
      const r = await rows(tx, sql`
        INSERT INTO notification (id, workspace_id, recipient_id, record_id, event_id, kind, message, actor_id, effect_id, sort_key)
        VALUES (${newId()}, ${c.workspace_id}, ${who}, ${c.record_id}, ${anchor.id}::bigint, 'automation', ${message}, ${system.id},
                ${`sla:${p.clockId}:${p.target}:${p.generation}:${p.breached ? "breached" : "warning"}`}, (SELECT max(id) FROM record_event))
        ON CONFLICT (recipient_id, effect_id) WHERE effect_id IS NOT NULL DO NOTHING RETURNING id`);
      told += r.length;
      if (r.length) await queuePush(tx, who, c.record_id);
    }
    return told;
  });
}

/** Once per (clock, target, generation); emits sla.breached only for the row it inserted. */
async function recordBreach(tx: Tx, c: ClockRow, t: SlaTarget, ts: TargetState, breachedAt: Date, recordedAt: Date): Promise<void> {
  const id = newId();
  const ins = await one<{ id: Id }>(tx, sql`
    INSERT INTO sla_breach (id, clock_id, target, generation, breached_at, recorded_at)
    VALUES (${id}, ${c.id}, ${t}, ${ts.generation}, ${breachedAt.toISOString()}::timestamptz, ${recordedAt.toISOString()}::timestamptz)
    ON CONFLICT (clock_id, target, generation) DO NOTHING RETURNING id`);
  if (!ins) return;
  await tx.execute(sql`
    INSERT INTO sla_notice (clock_id, target, generation, threshold, sent_at)
    VALUES (${c.id}, ${t}, ${ts.generation}, ${BREACH}, ${recordedAt.toISOString()}::timestamptz) ON CONFLICT DO NOTHING`);
  await emitSla(tx, c, "sla.breached", t, ts.generation, BREACH, `sla_breach:${id}`);
}

/**
 * `draft` is a mutated copy of `before`. Records breach evidence for targets met late, and books timers
 * for what is still pending.
 */
async function persist(tx: Tx, before: ClockRow, draft: ClockRow, at: Date, reason: string): Promise<ClockRow> {
  const ctx = await contextOf(tx, before);
  let segs = await segmentsOf(tx, before.id);

  for (const t of TARGETS) {
    const was = before[t], now = draft[t];
    if (!was || was.state !== "pending" || before.state !== "active") continue;
    const sameGen = !!now && now.generation === was.generation;
    const metNow = sameGen && now!.state === "met";
    // Only transitions that end this pending generation: met, stopped, cancelled, restarted.
    if (!metNow && sameGen && draft.state === "active") continue;
    const existing = await one<{ recorded_at: unknown }>(tx, sql`
      SELECT recorded_at FROM sla_breach WHERE clock_id = ${before.id} AND target = ${t} AND generation = ${was.generation}`);
    if (existing) {
      // The breach committed first: this completion is late, whatever its own clock said.
      const rec = toDate(existing.recorded_at)!;
      if (metNow) now!.metAt = rec > at ? rec : at;
      continue;
    }
    const deadline = thresholdAt(ctx, segs, t, was, BREACH);
    if (deadline && at.getTime() > deadline.getTime()) await recordBreach(tx, before, t, was, deadline, at);
  }

  if (draft.state === "active" && TARGETS.every((t) => !draft[t] || draft[t]!.state === "met")) draft.state = "completed";

  const wasRunning = isRunning(before) && segs.some((s) => !s.end);
  const nowRunning = isRunning(draft);
  if (wasRunning && !nowRunning) {
    await tx.execute(sql`
      UPDATE sla_segment SET ended_at = GREATEST(started_at, ${at.toISOString()}::timestamptz), end_reason = ${reason}
      WHERE clock_id = ${before.id} AND ended_at IS NULL`);
  } else if (!wasRunning && nowRunning) {
    await tx.execute(sql`INSERT INTO sla_segment (clock_id, started_at) VALUES (${before.id}, ${at.toISOString()}::timestamptz)`);
  }
  if (wasRunning !== nowRunning) segs = await segmentsOf(tx, before.id);

  for (const t of TARGETS) {
    const ts = draft[t];
    if (ts?.state === "pending") ts.dueAt = thresholdAt(ctx, segs, t, ts, BREACH);
  }

  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  const upd = await one<{ version: number }>(tx, sql`
    UPDATE sla_clock SET
      start_stage_id = ${draft.startStageId},
      state = ${draft.state}, waiting_stage = ${draft.waitingStage}, manual_pause = ${draft.manualPause}, pause_reason = ${draft.pauseReason},
      response_state = ${draft.response?.state ?? null}, response_generation = ${draft.response?.generation ?? 1},
      response_epoch = ${iso(draft.response?.epoch)}::timestamptz, response_met_at = ${iso(draft.response?.metAt)}::timestamptz,
      response_due_at = ${iso(draft.response?.dueAt)}::timestamptz,
      resolution_state = ${draft.resolution?.state ?? null}, resolution_generation = ${draft.resolution?.generation ?? 1},
      resolution_epoch = ${iso(draft.resolution?.epoch)}::timestamptz, resolution_met_at = ${iso(draft.resolution?.metAt)}::timestamptz,
      resolution_due_at = ${iso(draft.resolution?.dueAt)}::timestamptz,
      version = version + 1, updated_at = now()
    WHERE id = ${before.id} AND version = ${before.version}
    RETURNING version`);
  if (!upd) throw new DomainError("version_conflict", "The SLA clock changed underneath this update; try again.");
  draft.version = upd.version;

  if (draft.state === "active") await scheduleTimers(tx, draft, ctx, segs);
  return draft;
}

/** One delayed job per pending (target, threshold) not yet noticed. */
async function scheduleTimers(tx: Tx, c: ClockRow, ctx: Ctx, segs: Segment[]): Promise<void> {
  const sent = new Set((await rows<{ k: string }>(tx, sql`
    SELECT target || ':' || generation || ':' || threshold AS k FROM sla_notice WHERE clock_id = ${c.id}`)).map((r) => r.k));
  for (const t of TARGETS) {
    const ts = c[t];
    if (ts?.state !== "pending") continue;
    for (const threshold of [...ctx.pv.def.warnAt, BREACH]) {
      if (sent.has(`${t}:${ts.generation}:${threshold}`)) continue;
      const due = thresholdAt(ctx, segs, t, ts, threshold);
      if (!due) continue;
      await enqueueJob(tx, "sla.timer", { clockId: c.id, target: t, generation: ts.generation, threshold },
        { runAt: actsAt(due, threshold), idempotencyKey: `sla:${c.id}:${t}:${ts.generation}:${threshold}:${due.toISOString()}` });
    }
  }
}

const clone = (c: ClockRow): ClockRow => ({
  ...c, response: c.response ? { ...c.response } : null, resolution: c.resolution ? { ...c.resolution } : null,
});

function meet(d: ClockRow, t: SlaTarget, at: Date): void {
  const ts = d[t];
  if (ts?.state === "pending") { ts.state = "met"; ts.metAt = at; }
}

function restartTarget(d: ClockRow, t: SlaTarget, at: Date): void {
  const ts = d[t];
  if (ts) d[t] = { state: "pending", generation: ts.generation + 1, epoch: at, metAt: null, dueAt: null };
}

async function startClock(tx: Tx, rec: RecordRow, pv: PolicyVersion, at: Date, stage: StageDef | undefined, responded = false): Promise<ClockRow | null> {
  const id = newId();
  // On a private board, the calendar version the owner approved with the policy.
  const calVersion = pv.pinnedCalendar.pinned && (await boardIsPrivate(tx, rec.boardId))
    ? pv.pinnedCalendar.versionId
    : await currentCalendarVersionId(tx, rec.workspaceId, pv.calendarId);
  const def = pv.def;
  const atIso = at.toISOString();
  const ins = await one<Record<string, unknown>>(tx, sql`
    INSERT INTO sla_clock (id, workspace_id, record_id, object_type_id, policy_id, policy_version, calendar_version_id, state,
                           waiting_stage, started_at, start_stage_id,
                           response_state, response_epoch, resolution_state, resolution_epoch)
    VALUES (${id}, ${rec.workspaceId}, ${rec.id}, ${rec.objectTypeId}, ${pv.policyId}, ${pv.version}, ${calVersion}, 'active',
            ${stage?.category === "waiting"}, ${atIso}::timestamptz, ${stage?.id ?? null},
            ${def.response ? "pending" : null}, ${def.response ? atIso : null}::timestamptz,
            ${def.resolution ? "pending" : null}, ${def.resolution ? atIso : null}::timestamptz)
    ON CONFLICT (record_id, policy_id) DO NOTHING RETURNING *`);
  if (!ins) return null;
  const fresh = clockFrom(ins);
  if (responded) meet(fresh, "response", at);
  // From a not-yet-running copy, so the first segment opens at `at`.
  return persist(tx, { ...clone(fresh), state: "stopped" }, fresh, at, "start");
}

async function boardIsPrivate(tx: Tx, boardId: Id): Promise<boolean> {
  return (await one<{ v: string }>(tx, sql`SELECT visibility AS v FROM board WHERE id = ${boardId}`))?.v === "private";
}

async function recordMatches(tx: Tx, defs: ObjectTypeDef, def: SlaDefinition, rec: RecordRow): Promise<boolean> {
  if (def.match.boardIds && !def.match.boardIds.includes(rec.boardId)) return false;
  // A policy naming no board never starts a clock on a private board: an admin approves it, and an admin
  // never changes how a private board behaves. That covers older board-less policies too.
  if (!def.match.boardIds && (await boardIsPrivate(tx, rec.boardId))) return false;
  for (const m of def.match.fields ?? []) {
    const f = defs.fields.find((x) => x.id === m.fieldId);
    if (!f) return false;
    if (f.type === "link") {
      const hit = f.options.inverseOf
        ? await one(tx, sql`SELECT 1 FROM record_link WHERE field_id = ${f.options.inverseOf} AND to_record = ${rec.id} AND from_record::text = ANY(${`{${m.anyOf.join(",")}}`}::text[])`)
        : await one(tx, sql`SELECT 1 FROM record_link WHERE field_id = ${f.id} AND from_record = ${rec.id} AND to_record::text = ANY(${`{${m.anyOf.join(",")}}`}::text[])`);
      if (!hit) return false;
      continue;
    }
    const v = rec.values[f.key];
    const vals = Array.isArray(v) ? v.map(String) : v === null || v === undefined ? [] : [String(v)];
    if (!vals.some((x) => m.anyOf.includes(x))) return false;
  }
  return true;
}

const stageFor = (defs: ObjectTypeDef, fieldId: Id, values: Record<string, unknown> | undefined): StageDef | undefined => {
  const f = defs.fields.find((x) => x.id === fieldId);
  if (!f || !values) return undefined;
  return (defs.stages.get(f.id) ?? []).find((s) => s.key === values[f.key]);
};
const isEmpty = (v: unknown) => v === null || v === undefined || (Array.isArray(v) && v.length === 0);
const CLOSED = new Set(["done", "cancelled"]);

/** Inside every record command's transaction, with the record row already locked. */
export async function slaWriteHook(tx: Tx, change: RecordChange): Promise<void> {
  const rec = change.record;
  const read = () => one<{ p: boolean; c: boolean }>(tx, sql`
    SELECT EXISTS (SELECT 1 FROM sla_policy WHERE object_type_id = ${rec.objectTypeId} AND archived_at IS NULL) AS p,
           EXISTS (SELECT 1 FROM sla_clock WHERE record_id = ${rec.id}) AS c`);
  // A new record has no clock yet, so what is read for one of a batch holds for the rest.
  const flags = change.kind === "created" ? await oncePerSnapshot(tx, slaWriteHook, rec.objectTypeId, read) : await read();
  if (!flags?.p && !flags?.c) return;

  let at = change.kind === "archived" ? rec.archivedAt ?? rec.updatedAt : change.kind === "created" ? rec.createdAt : rec.updatedAt;
  let clientComment = false;
  if (change.kind === "commented") {
    // A client's own comment from the portal is the client asking, never the team's response.
    const cm = await one<{ visibility: string; created_at: unknown; author_kind: string }>(tx, sql`
      SELECT c.visibility, c.created_at, p.kind AS author_kind FROM comment c JOIN principal p ON p.id = c.author_id WHERE c.event_id = ${change.eventId}`);
    if (cm) { at = toDate(cm.created_at)!; clientComment = cm.visibility === "client" && cm.author_kind !== "client"; }
  }
  const defs = await loadTypeDefs(tx, rec.objectTypeId);
  const clocks = flags.c ? await lockClocks(tx, rec.id) : [];

  for (const c of clocks) {
    const { pv } = await contextOf(tx, c);
    const def = pv.def;
    const d = clone(c);
    const before = stageFor(defs, def.statusFieldId, change.before?.values);
    const after = stageFor(defs, def.statusFieldId, rec.values);
    const stageChanged = change.kind !== "created" && !!change.before && before?.id !== after?.id;
    let reason = "change";

    if (change.kind === "archived") {
      if (c.state === "active") { d.state = "cancelled"; reason = "archived"; }
    } else if (change.kind === "restored") {
      // Only the archive cancels a clock at an open stage: it carries on, its time in the archive not counted.
      if (c.state === "cancelled" && !(after && CLOSED.has(after.category))) {
        d.state = "active";
        d.waitingStage = after?.category === "waiting";
        reason = "restored";
      }
    } else if (c.state === "active") {
      if (stageChanged && after) {
        reason = `stage:${after.key}`;
        if (after.category === "done") { meet(d, "response", at); meet(d, "resolution", at); }
        else if (after.category === "cancelled") d.state = "cancelled";
        else d.waitingStage = after.category === "waiting";
        const mb = def.response?.metBy;
        if (mb?.kind === "left_start_stage" && c.startStageId && before?.id === c.startStageId && after.id !== c.startStageId) meet(d, "response", at);
        if (mb?.kind === "stage" && after.id === mb.stageId) meet(d, "response", at);
      }
      const mb = def.response?.metBy;
      if (mb?.kind === "assigned") {
        const f = defs.fields.find((x) => x.id === mb.fieldId);
        if (f && change.before && isEmpty(change.before.values[f.key]) && !isEmpty(rec.values[f.key])) meet(d, "response", at);
      }
      if (mb?.kind === "client_comment" && clientComment) meet(d, "response", at);
    } else if ((c.state === "completed" || c.state === "cancelled") && stageChanged && before && CLOSED.has(before.category) && after && !CLOSED.has(after.category)) {
      // Leaving done restarts resolution if the policy says so; otherwise it stays met.
      if (c.state === "cancelled") {
        d.state = "active";
      } else if (def.reopen === "restart" && def.resolution) {
        d.state = "active";
        restartTarget(d, "resolution", at);
      }
      d.waitingStage = after.category === "waiting";
      reason = "reopen";
    }

    if (JSON.stringify(d) !== JSON.stringify(c)) await persist(tx, c, d, at, reason);
  }

  if (!clocks.length && flags.p && change.kind !== "archived") {
    for (const pv of await livePolicies(tx, rec.objectTypeId)) {
      if (!(await recordMatches(tx, defs, pv.def, rec))) continue;
      const after = stageFor(defs, pv.def.statusFieldId, rec.values);
      const before = stageFor(defs, pv.def.statusFieldId, change.before?.values);
      const starts = pv.def.start.on === "created"
        ? change.kind === "created"
        : !!after && after.id === pv.def.start.stageId && (change.kind === "created" || before?.id !== after.id);
      if (starts) {
        const mb = pv.def.response?.metBy;
        const field = mb?.kind === "assigned" && defs.fields.find((f) => f.id === mb.fieldId);
        const responded = !!field && isEmpty(change.before?.values[field.key]) && !isEmpty(rec.values[field.key]);
        await startClock(tx, rec, pv, at, after, responded);
      }
      break; // The lowest-ranked matching policy decides, started or not
    }
  }
}

const g = globalThis as unknown as { __sechuraSlaHook?: () => void };
export function registerSlaHook(): void {
  g.__sechuraSlaHook ??= registerWriteHook(slaWriteHook);
}

/** "A visit or booking scheduled" meets that response target. */
export async function slaBookingScheduled(tx: Tx, recordId: Id, at: Date): Promise<void> {
  const any = await one(tx, sql`SELECT 1 FROM sla_clock WHERE record_id = ${recordId} AND state = 'active' AND response_state = 'pending'`);
  if (!any) return;
  for (const c of await lockClocks(tx, recordId)) {
    if (c.state !== "active" || c.response?.state !== "pending") continue;
    const { pv } = await contextOf(tx, c);
    if (pv.def.response?.metBy.kind !== "booking_scheduled") continue;
    const d = clone(c);
    meet(d, "response", at);
    await persist(tx, c, d, at, "booking");
  }
}

export interface TimerPayload { clockId: Id; target: SlaTarget; generation: number; threshold: number }

/**
 * A late timer recomputes its instant from the segments first; one that finds the clock paused, moved on
 * or met does nothing (a resume schedules again); an early one re-books itself.
 */
export async function fireSlaTimer(p: TimerPayload, now: Date = new Date()): Promise<"breached" | "warned" | "rescheduled" | "noop"> {
  return withCommandTx(async (tx) => {
    const r = await one<Record<string, unknown>>(tx, sql`SELECT * FROM sla_clock WHERE id = ${p.clockId} FOR UPDATE`);
    if (!r) return "noop";
    const c = clockFrom(r);
    const ts = c[p.target];
    if (c.state !== "active" || !ts || ts.state !== "pending" || ts.generation !== p.generation) return "noop";
    const ctx = await contextOf(tx, c);
    const segs = await segmentsOf(tx, c.id);
    const due = thresholdAt(ctx, segs, p.target, ts, p.threshold);
    if (!due) return "noop";
    const runAt = actsAt(due, p.threshold);
    if (runAt.getTime() > now.getTime()) {
      // Keyed by this firing too: a re-booked job may carry the same instant (clock skew).
      await enqueueJob(tx, "sla.timer", { ...p }, { runAt, idempotencyKey: `sla:${c.id}:${p.target}:${p.generation}:${p.threshold}:${due.toISOString()}:after:${now.toISOString()}` });
      return "rescheduled";
    }
    let outcome: "breached" | "warned" | "noop" = "noop";
    if (p.threshold >= BREACH) {
      const had = await one(tx, sql`SELECT 1 FROM sla_breach WHERE clock_id = ${c.id} AND target = ${p.target} AND generation = ${p.generation}`);
      if (!had) { await recordBreach(tx, c, p.target, ts, due, now); outcome = "breached"; }
    } else {
      const ins = await one(tx, sql`
        INSERT INTO sla_notice (clock_id, target, generation, threshold, sent_at)
        VALUES (${c.id}, ${p.target}, ${p.generation}, ${p.threshold}, ${now.toISOString()}::timestamptz)
        ON CONFLICT DO NOTHING RETURNING 1`);
      if (ins) {
        await emitSla(tx, c, "sla.warning", p.target, p.generation, p.threshold, `sla_notice:${c.id}:${p.target}:${p.generation}:${p.threshold}`);
        outcome = "warned";
      }
    }
    // Ours only if nobody moved the clock since we read it.
    const cas = await one(tx, sql`UPDATE sla_clock SET version = version + 1 WHERE id = ${c.id} AND version = ${c.version} RETURNING 1`);
    if (!cas) throw new DomainError("version_conflict", "The SLA clock changed underneath its timer.");
    return outcome;
  });
}

export type SlaOp = "start" | "pause" | "resume" | "stop";
export interface SlaOpResult { clockId: Id | null; changed: boolean; state: ClockRow["state"] | null }

/**
 * Needs the `update` write action, re-checked now; an unreadable record is not_found. `start` restarts a
 * stopped or cancelled clock with fresh targets; pause/resume add or clear an explicit pause with a
 * reason; `stop` ends the clock without meeting it.
 */
export async function applySlaOp(ctx: CommandContext, input: { recordId: Id; policy: string; op: SlaOp; reason?: string }): Promise<SlaOpResult> {
  const { scope, defs, rec, view } = await lockForWrite(ctx, input.recordId);
  assertCanWrite(scope, "update", view, view);
  const p = await policyRow(ctx.tx, rec.row.workspaceId, input.policy);
  if (!p || p.objectTypeId !== rec.row.objectTypeId) throw new DomainError("validation", "That SLA policy doesn't apply to this record.", { field: "policy" });
  const at = ctx.now ?? new Date();
  const c = (await lockClocks(ctx.tx, rec.row.id)).find((x) => x.policyId === p.id);
  const result = (x: ClockRow | null, changed: boolean): SlaOpResult => ({ clockId: x?.id ?? null, changed, state: x?.state ?? null });

  if (input.op === "start") {
    if (!c) {
      const pv = await loadPolicyVersion(ctx.tx, p.id, p.currentVersion);
      const started = await startClock(ctx.tx, rec.row, pv, at, stageFor(defs, pv.def.statusFieldId, rec.row.values));
      return result(started, !!started);
    }
    if (c.state !== "stopped" && c.state !== "cancelled") return result(c, false);
    const d = clone(c);
    d.state = "active";
    d.manualPause = false;
    d.pauseReason = null;
    const { pv } = await contextOf(ctx.tx, c);
    const stage = stageFor(defs, pv.def.statusFieldId, rec.row.values);
    d.startStageId = stage?.id ?? null;
    d.waitingStage = stage?.category === "waiting";
    restartTarget(d, "response", at);
    restartTarget(d, "resolution", at);
    return result(await persist(ctx.tx, c, d, at, "start_sla"), true);
  }
  if (!c || c.state !== "active") return result(c ?? null, false);
  const d = clone(c);
  const reason = (input.reason ?? "").trim().slice(0, 500);
  if (input.op === "pause") {
    if (c.manualPause) return result(c, false);
    d.manualPause = true;
    d.pauseReason = reason || "pause_sla";
  } else if (input.op === "resume") {
    if (!c.manualPause) return result(c, false);
    d.manualPause = false;
    d.pauseReason = null;
  } else {
    d.state = "stopped";
  }
  return result(await persist(ctx.tx, c, d, at, reason ? `${input.op}_sla:${reason}` : `${input.op}_sla`), true);
}

/** Callers check access to the record first. */
export async function clocksOf(tx: Tx, recordId: Id): Promise<Array<ClockRow & { breaches: Array<{ target: SlaTarget; generation: number; breachedAt: Date; recordedAt: Date }> }>> {
  const cs = (await rows<Record<string, unknown>>(tx, sql`SELECT * FROM sla_clock WHERE record_id = ${recordId} ORDER BY started_at, id`)).map(clockFrom);
  const out = [];
  for (const c of cs) {
    const b = await rows<{ target: SlaTarget; generation: number; breached_at: unknown; recorded_at: unknown }>(tx, sql`
      SELECT target, generation, breached_at, recorded_at FROM sla_breach WHERE clock_id = ${c.id} ORDER BY breached_at`);
    out.push({ ...c, breaches: b.map((x) => ({ target: x.target, generation: Number(x.generation), breachedAt: toDate(x.breached_at)!, recordedAt: toDate(x.recorded_at)! })) });
  }
  return out;
}
