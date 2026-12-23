import { logError } from "@/lib/ops/log";
import { sql } from "drizzle-orm";
import { addBusinessMs, shiftBusinessDays } from "@codefox/shared/calendar/business-time.ts";
import { emitTrigger, type TriggerEvent } from "@/lib/automations/contract";
import { one, rows, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
import { currentCalendarVersionId, loadCalendarVersion } from "../calendar/calendar";
import { ident } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import type { Id } from "../types";
import { lastCronFireIn, parseCron } from "./cron";

/**
 * Each trigger is a sweep over a WATCH across the window since that watch's last sweep. A new watch starts
 * at now: nothing in the past fires. `sourceEventId` is stable, so a re-swept window dispatches nothing
 * twice. The run engine supplies the watches (`setTimeWatchSource` at boot).
 */
export type Duration = { amount: number; unit: "minutes" | "hours" | "days" | "business_hours" | "business_days" };
/** A signed offset from a date field, e.g. `-2bd`. */
export type DateOffset = { amount: number; unit: "minutes" | "hours" | "days" | "business_days" };

/**
 * `automationId`: only that automation is offered this watch's emissions, not another of the same trigger
 * kind on the same board.
 */
export type TimeWatch = (
  | { kind: "date.reached"; key: string; workspaceId: Id; automationId?: Id; objectTypeId: Id; boardIds: Id[]; fieldId: Id; offset: DateOffset }
  | { kind: "record.idle"; key: string; workspaceId: Id; automationId?: Id; objectTypeId: Id; boardIds: Id[]; idle: Duration }
  | { kind: "schedule"; key: string; workspaceId: Id; automationId: Id; cron: string }
) & {
  /** A sweep after a republish emits nothing for an older version. */
  version?: number;
};

type WatchSource = (tx: Tx) => Promise<TimeWatch[]>;
const g = globalThis as unknown as { __sechuraTimeWatches?: WatchSource };
export function setTimeWatchSource(fn: WatchSource | null): void {
  if (fn) g.__sechuraTimeWatches = fn;
  else delete g.__sechuraTimeWatches;
}
export const hasTimeWatchSource = (): boolean => !!g.__sechuraTimeWatches;

/** `-2bd`, `+3d`, `4h`, `30m`, `0`. */
export function parseDateOffset(expr: string): DateOffset {
  const m = /^\s*([+-]?)\s*(\d{1,5})\s*(m|h|d|bd)?\s*$/.exec(expr);
  if (!m) throw new Error(`bad offset "${expr}"`);
  const amount = Number(m[2]) * (m[1] === "-" ? -1 : 1);
  const unit = ({ m: "minutes", h: "hours", d: "days", bd: "business_days" } as const)[(m[3] ?? "d") as "m" | "h" | "d" | "bd"];
  return { amount, unit };
}

const root = { causalRootId: null, depth: 0, actorKind: "automation" as const };
/** Never an archived board; its sweep moves on all the same, so a restored board starts from then. */
const boardFilter = (alias: string, ids: Id[]) => sql`AND ${sql.identifier(alias)}.board_id IN (SELECT id FROM board WHERE archived_at IS NULL)
  ${ids.length ? sql`AND ${sql.identifier(alias)}.board_id::text = ANY(${`{${ids.join(",")}}`}::text[])` : sql``}`;

async function workspaceZone(tx: Tx, workspaceId: Id): Promise<string> {
  return (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${workspaceId}`))?.timezone ?? "UTC";
}

/** Records whose (date field + offset) falls in (from, to]. */
async function sweepDateReached(tx: Tx, w: Extract<TimeWatch, { kind: "date.reached" }>, from: Date, to: Date): Promise<number> {
  const defs = await loadTypeDefs(tx, w.objectTypeId);
  const f = defs.fields.find((x) => x.id === w.fieldId && !x.archivedAt);
  if (!f?.columnName || (f.type !== "date" && f.type !== "datetime")) return 0;
  const tz = await workspaceZone(tx, w.workspaceId);
  const col = sql`r.${ident(f.columnName)}`;
  // A date is its local midnight.
  const local = f.type === "date" ? sql`${col}::timestamp` : sql`(${col} AT TIME ZONE ${tz})`;
  const { amount, unit } = w.offset;
  let candidates: Array<{ id: Id; board_id: Id; base: unknown; fires: unknown }>;
  const base = sql`(${local} AT TIME ZONE ${tz})`;
  const window = (fires: ReturnType<typeof sql>) => sql`
    SELECT r.id, r.board_id, ${base} AS base, ${fires} AS fires FROM ${ident(defs.tableName)} r
    WHERE r.archived_at IS NULL AND ${col} IS NOT NULL ${boardFilter("r", w.boardIds)}
      AND ${fires} > ${from.toISOString()}::timestamptz AND ${fires} <= ${to.toISOString()}::timestamptz`;
  if (unit === "days") {
    candidates = await rows(tx, window(sql`((${local} + make_interval(days => ${amount}::int)) AT TIME ZONE ${tz})`));
  } else if (unit === "hours" || unit === "minutes") {
    candidates = await rows(tx, window(sql`(${base} + make_interval(mins => ${unit === "hours" ? amount * 60 : amount}::int))`));
  } else {
    // Bound in SQL generously, decide exactly with the workspace calendar.
    const cal = await loadCalendarVersion(tx, await currentCalendarVersionId(tx, w.workspaceId, null));
    // A whole stretch of closed days can map to the same working date: bracket it with the adjacent working
    // days, including the entire local days at both ends.
    const lower = shiftBusinessDays(cal, from, -amount - 1);
    const upper = shiftBusinessDays(cal, to, -amount + 1);
    const pre = await rows<{ id: Id; board_id: Id; base: unknown }>(tx, sql`
      SELECT r.id, r.board_id, ${base} AS base FROM ${ident(defs.tableName)} r
      WHERE r.archived_at IS NULL AND ${col} IS NOT NULL ${boardFilter("r", w.boardIds)}
        AND ${base} > ${lower.toISOString()}::timestamptz - interval '2 days'
        AND ${base} <= ${upper.toISOString()}::timestamptz + interval '2 days'`);
    candidates = pre.map((c) => ({ ...c, fires: shiftBusinessDays(cal, toDate(c.base)!, amount) }))
      .filter((c) => (c.fires as Date).getTime() > from.getTime() && (c.fires as Date).getTime() <= to.getTime());
  }
  for (const c of candidates) {
    const event: TriggerEvent = {
      kind: "date.reached", workspaceId: w.workspaceId, boardId: c.board_id, recordId: c.id, ...(w.automationId ? { automationId: w.automationId } : {}),
      sourceEventId: `date.reached:${c.id}:${w.fieldId}:${amount}${unit}:${toDate(c.base)!.toISOString()}`,
    };
    await emitTrigger(tx, { event, ...root });
  }
  return candidates.length;
}

const MINUTE = 60_000;

/**
 * Crossing into idleness within (from, to]. A change the automation made itself starts no new spell: idle
 * since somebody else last changed it (the first event at a version is the change; comments and time
 * logged come after it).
 */
async function sweepIdle(tx: Tx, w: Extract<TimeWatch, { kind: "record.idle" }>, from: Date, to: Date): Promise<number> {
  const defs = await loadTypeDefs(tx, w.objectTypeId);
  const { amount, unit } = w.idle;
  const key = `${amount}${unit}`;
  let hits: Array<{ id: Id; board_id: Id; since: unknown }>;
  const table = ident(defs.tableName);
  const self = w.automationId ? (await one<{ id: Id }>(tx, sql`SELECT service_principal_id AS id FROM automation WHERE id = ${w.automationId}`))?.id : undefined;
  const since = self ? sql`(CASE WHEN r.updated_by <> ${self} THEN r.updated_at ELSE (
    SELECT max(e.created_at) FROM record_event e WHERE e.record_id = r.id AND e.principal_id <> ${self}
      AND NOT EXISTS (SELECT 1 FROM record_event p WHERE p.record_id = e.record_id AND p.record_version = e.record_version AND p.id < e.id)) END)` : sql`r.updated_at`;
  if (unit === "minutes" || unit === "hours" || unit === "days") {
    const interval = unit === "days" ? sql`make_interval(days => ${amount}::int)` : sql`make_interval(mins => ${unit === "hours" ? amount * 60 : amount}::int)`;
    hits = await rows(tx, sql`
      SELECT * FROM (
        SELECT r.id, r.board_id, ${since} AS since FROM ${table} r
        WHERE r.archived_at IS NULL ${boardFilter("r", w.boardIds)} AND r.updated_at + ${interval} > ${from.toISOString()}::timestamptz) i
      WHERE i.since + ${interval} > ${from.toISOString()}::timestamptz AND i.since + ${interval} <= ${to.toISOString()}::timestamptz`);
  } else {
    const cal = await loadCalendarVersion(tx, await currentCalendarVersionId(tx, w.workspaceId, null));
    const reach = (u: Date) => unit === "business_days" ? shiftBusinessDays(cal, u, amount) : addBusinessMs(cal, u, amount * 60 * MINUTE);
    // A business day keeps local hours and minutes, losing seconds and crossing DST: leave room for both here.
    // The exact test below owns the crossing.
    const wallMs = unit === "business_days" ? amount * 1440 * MINUTE : amount * 60 * MINUTE;
    const upper = new Date(to.getTime() - wallMs + (unit === "business_days" ? 86_400_000 + MINUTE : 0));
    let lower = new Date(from.getTime() - wallMs);
    for (let i = 0; i < 12 && reach(lower).getTime() > from.getTime(); i++) lower = new Date(lower.getTime() - Math.max(wallMs, 86_400_000) * 2 ** i);
    const pre = await rows<{ id: Id; board_id: Id; since: unknown }>(tx, sql`
      SELECT * FROM (
        SELECT r.id, r.board_id, ${since} AS since FROM ${table} r
        WHERE r.archived_at IS NULL ${boardFilter("r", w.boardIds)} AND r.updated_at > ${lower.toISOString()}::timestamptz) i
      WHERE i.since > ${lower.toISOString()}::timestamptz AND i.since <= ${upper.toISOString()}::timestamptz`);
    hits = pre.filter((c) => { const t = reach(toDate(c.since)!).getTime(); return t > from.getTime() && t <= to.getTime(); });
  }
  for (const h of hits) {
    const event: TriggerEvent = {
      kind: "record.idle", workspaceId: w.workspaceId, boardId: h.board_id, recordId: h.id, ...(w.automationId ? { automationId: w.automationId } : {}),
      sourceEventId: `record.idle:${h.id}:${key}:${toDate(h.since)!.toISOString()}`,
    };
    await emitTrigger(tx, { event, ...root });
  }
  return hits.length;
}

async function sweepSchedule(tx: Tx, w: Extract<TimeWatch, { kind: "schedule" }>, from: Date, to: Date): Promise<number> {
  const fire = lastCronFireIn(parseCron(w.cron), from, to, await workspaceZone(tx, w.workspaceId));
  if (!fire) return 0;
  // Nothing to do when every board it acts on is archived.
  const on = await one<{ archived: boolean | null }>(tx, sql`
    SELECT bool_and(b.archived_at IS NOT NULL) AS archived FROM automation_grant g JOIN board b ON b.id = g.board_id WHERE g.automation_id = ${w.automationId}`);
  if (on?.archived) return 0;
  await emitTrigger(tx, {
    event: { kind: "schedule", workspaceId: w.workspaceId, automationId: w.automationId, firesAt: fire.toISOString(), sourceEventId: `schedule:${w.automationId}:${fire.toISOString()}` },
    ...root,
  });
  return 1;
}

/**
 * In its own transaction, under its mark's row lock, so two workers can't sweep the same window. Returns
 * emissions.
 */
export async function sweepWatch(w: TimeWatch, now: Date = new Date()): Promise<number> {
  return withCommandTx(async (tx) => {
    await tx.execute(sql`
      INSERT INTO trigger_sweep_mark (watch_key, workspace_id, swept_to) VALUES (${w.key}, ${w.workspaceId}, ${now.toISOString()}::timestamptz)
      ON CONFLICT (watch_key) DO NOTHING`);
    const mark = await one<{ swept_to: unknown }>(tx, sql`SELECT swept_to FROM trigger_sweep_mark WHERE watch_key = ${w.key} FOR UPDATE`);
    const from = toDate(mark!.swept_to)!;
    if (now.getTime() <= from.getTime()) return 0;
    // A watch read before a republish is stale. The share lock waits for a publish in flight, so the version
    // checked here is the one dispatch pins in this transaction.
    if (w.automationId && w.version !== undefined) {
      const a = await one<{ current_version: number }>(tx, sql`
        SELECT current_version FROM automation WHERE id = ${w.automationId} AND archived_at IS NULL FOR SHARE`);
      if (a?.current_version !== w.version) return 0;
    }
    const n = w.kind === "date.reached" ? await sweepDateReached(tx, w, from, now)
      : w.kind === "record.idle" ? await sweepIdle(tx, w, from, now)
      : await sweepSchedule(tx, w, from, now);
    await tx.execute(sql`UPDATE trigger_sweep_mark SET swept_to = ${now.toISOString()}::timestamptz WHERE watch_key = ${w.key}`);
    return n;
  });
}

export async function sweepAllWatches(now: Date = new Date()): Promise<number> {
  const source = g.__sechuraTimeWatches;
  if (!source) return 0;
  const watches = await withCommandTx((tx) => source(tx));
  let n = 0;
  for (const w of watches) {
    try {
      n += await sweepWatch(w, now);
    } catch (error) {
      // The failed transaction left the mark untouched for the next tick.
      logError(`calendar.tick watch ${w.key}`, error);
    }
  }
  return n;
}
