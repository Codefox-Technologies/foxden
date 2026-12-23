import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { decideAccess } from "@/lib/access/feed";
import { AI_WORDS, aiNotReady } from "@/lib/ai/client";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { onlyCampaigns } from "@/lib/campaigns/only";
import type { Env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { campaigns, forms, jobOutbox, socialAccounts, studioRoutines, studioRuns, templates, users, type RoutineMaterial, type RoutinePlace, type RoutineSchedule, type RoutineStart, type RunOutcome, type StudioDraftKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { isZone, nextMonthly, nextWeekly } from "@/lib/time/zones";
import { pollReleases } from "./corsac/releases";
import { createDraft } from "./drafts";
import { SUITE_FIND_MAX } from "@codefox/shared/contracts/suite-graph.ts";
import { findMaterial, parseMaterialId, type MaterialOptions } from "./material/client";
import { UNATTENDED } from "./material/presence";
import { resubscribe, subscriptionChanged } from "./subscribe";
import { materialOn } from "./settings";
import { DRAFT_LIMITS, MATERIAL_OFF, ROUTINE_COPY, ROUTINE_LIMITS, ROUTINE_REFUSE, RUN_WORDS, whenWords } from "./words";
import { seriesGapDays, seriesRow } from "./gaps";
import { createPageDraft } from "./page-drafts";
import { createPostDraft } from "./post-drafts";

/**
 * A routine reads as its owner at the time of the run, every read minted `unattended`, so only while that person has
 * allowed it in Foxden Admin. Its one act is a draft: it never sends, schedules or asks for anything. Only its owner
 * changes or runs it; a person who can manage the app may switch it off or remove it, and nothing else; everyone else
 * sees its name, its owner and when it runs, never its brief, sources, pages, title words or runs.
 */

export type RoutineRow = typeof studioRoutines.$inferSelect;
export type RunRow = typeof studioRuns.$inferSelect;

export const STUDIO_TICK_MS = 5 * 60_000;

/** Null for a routine that runs after meetings. Pure, DST-safe. */
export function nextRunAt(schedule: RoutineSchedule, timeZone: string, after: Date): Date | null {
  if (schedule.kind === "monthly") return nextMonthly(after, schedule.day, schedule.time, timeZone);
  if (schedule.kind === "weekly") return nextWeekly(after, schedule.weekday, schedule.time, timeZone);
  return null;
}

export interface RoutineInput {
  name?: unknown;
  brief?: unknown;
  when?: unknown;
  timeZone?: unknown;
  material?: unknown;
  startFrom?: unknown;
  on?: unknown;
  makes?: unknown;
  place?: unknown;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function readSchedule(raw: unknown): Refused | RoutineSchedule {
  if (!raw || typeof raw !== "object") return { error: ROUTINE_REFUSE.when };
  const w = raw as Record<string, unknown>;
  if (w.kind === "monthly" || w.kind === "weekly") {
    if (typeof w.time !== "string" || !HHMM.test(w.time)) return { error: ROUTINE_REFUSE.time };
    if (w.kind === "monthly") {
      const day = Number(w.day);
      if (!Number.isInteger(day) || day < 1 || day > 28) return { error: ROUTINE_REFUSE.day };
      return { kind: "monthly", day, time: w.time };
    }
    const weekday = Number(w.weekday);
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) return { error: ROUTINE_REFUSE.weekday };
    return { kind: "weekly", weekday, time: w.time };
  }
  if (w.kind === "after_meeting") {
    const titleHas = typeof w.title_has === "string" ? w.title_has.replace(/\s+/g, " ").trim() : "";
    if (!titleHas || titleHas.length > ROUTINE_LIMITS.titleHas) return { error: ROUTINE_REFUSE.titleHas };
    const cap = w.daily_cap === undefined || w.daily_cap === null || w.daily_cap === "" ? 3 : Number(w.daily_cap);
    if (!Number.isInteger(cap) || cap < 1 || cap > 10) return { error: ROUTINE_REFUSE.cap };
    return { kind: "after_meeting", title_has: titleHas, daily_cap: cap };
  }
  return { error: ROUTINE_REFUSE.when };
}

/** A source left out keeps what it had. */
function readMaterialChoice(raw: unknown, current: RoutineMaterial | null): Refused | RoutineMaterial {
  const base = current ?? { calls: false, meetings: false, pages: [] };
  if (raw === undefined || raw === null) return base;
  if (typeof raw !== "object") return { error: ROUTINE_REFUSE.material };
  const m = raw as Record<string, unknown>;
  const pages = m.page_ids ?? m.pages;
  if (pages !== undefined && (!Array.isArray(pages) || pages.some((p) => typeof p !== "string" || parseMaterialId(p)?.app !== "library"))) return { error: ROUTINE_REFUSE.pages };
  if (Array.isArray(pages) && pages.length > 5) return { error: ROUTINE_REFUSE.tooManyPages };
  return {
    calls: m.calls === undefined ? base.calls : m.calls === true,
    meetings: m.meetings === undefined ? base.meetings : m.meetings === true,
    pages: pages === undefined ? base.pages : [...new Set(pages as string[])],
  };
}

function readStart(raw: unknown): Refused | RoutineStart | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "object") return { error: ROUTINE_REFUSE.start };
  const s = raw as Record<string, unknown>;
  if (typeof s.template_id === "string" && s.template_id) return { kind: "template", id: s.template_id };
  if (typeof s.last_campaign_on_topic === "string" && s.last_campaign_on_topic) return { kind: "last_campaign", topic_id: s.last_campaign_on_topic };
  if (s.kind === "template" && typeof s.id === "string") return { kind: "template", id: s.id };
  if (s.kind === "last_campaign" && typeof s.topic_id === "string") return { kind: "last_campaign", topic_id: s.topic_id };
  return { error: ROUTINE_REFUSE.start };
}

type Values = Pick<RoutineRow, "name" | "brief" | "schedule" | "timeZone" | "material" | "startFrom" | "makes" | "place">;

function readPlace(makes: StudioDraftKind, raw: unknown, current: RoutinePlace | null): Refused | RoutinePlace {
  if (makes === "email") return null;
  const p = raw === undefined ? current : raw;
  const o = p && typeof p === "object" ? (p as Record<string, unknown>) : {};
  if (makes === "post") {
    if (typeof o.series_id === "string" && o.series_id) return { series_id: o.series_id };
    const ids = o.account_ids;
    if (Array.isArray(ids) && ids.length && ids.every((x) => typeof x === "string")) return { account_ids: [...new Set(ids as string[])].slice(0, 10) };
    return { error: ROUTINE_REFUSE.postPlace };
  }
  if (o.form_id === undefined || o.form_id === null || o.form_id === "") return { form_id: null };
  return typeof o.form_id === "string" ? { form_id: o.form_id } : { error: ROUTINE_REFUSE.form };
}

async function checkPlace(dbx: DbOrTx, place: RoutinePlace): Promise<Refused | null> {
  if (place && "series_id" in place) {
    const series = await seriesRow(dbx, place.series_id);
    if (!series) return { error: ROUTINE_REFUSE.noSeries };
    if (!series.weekday) return { error: ROUTINE_REFUSE.noWeekday(series.name) };
  }
  if (place && "form_id" in place && place.form_id) {
    const [f] = await dbx.select({ archivedAt: forms.archivedAt, kind: forms.kind }).from(forms).where(eq(forms.id, place.form_id)).limit(1);
    if (!f || f.archivedAt || f.kind !== "growth") return { error: ROUTINE_REFUSE.form };
  }
  return null;
}

function readRoutine(current: Values | null, input: RoutineInput): Refused | Values {
  const name = input.name === undefined ? current?.name : typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (!name) return { error: ROUTINE_REFUSE.name };
  if (name.length > ROUTINE_LIMITS.name) return { error: ROUTINE_REFUSE.nameLong };
  const brief = input.brief === undefined ? current?.brief : typeof input.brief === "string" ? input.brief.trim() : "";
  if (!brief) return { error: ROUTINE_REFUSE.brief };
  if (brief.length > DRAFT_LIMITS.brief) return { error: ROUTINE_REFUSE.briefLong };
  const schedule = input.when === undefined && current ? current.schedule : readSchedule(input.when);
  if ("error" in schedule) return schedule;
  // Material off on this server: nothing to read and no meeting to follow is taken.
  if (!materialOn() && ((input.when !== undefined && schedule.kind === "after_meeting") || (input.material !== undefined && input.material !== null))) return { error: MATERIAL_OFF };
  const timeZone = input.timeZone === undefined && current ? current.timeZone : input.timeZone;
  if (!isZone(timeZone)) return { error: ROUTINE_REFUSE.zone(String(timeZone ?? "")) };
  const material = readMaterialChoice(input.material, current?.material ?? null);
  if ("error" in material) return material;
  const startFrom = input.startFrom === undefined && current ? current.startFrom : readStart(input.startFrom);
  if (startFrom && "error" in startFrom) return startFrom;
  const makes = input.makes === undefined ? (current?.makes ?? "email") : input.makes;
  if (makes !== "email" && makes !== "post" && makes !== "page") return { error: ROUTINE_REFUSE.makes };
  if (makes !== "email" && startFrom && input.startFrom !== undefined) return { error: ROUTINE_REFUSE.startEmail };
  const place = readPlace(makes, input.place, current && current.makes === makes ? current.place : null);
  if (place && "error" in place) return place;
  return { name, brief, schedule, timeZone, material, startFrom: makes === "email" ? startFrom : null, makes, place };
}

const isOwner = (by: Pick<User, "id">, routine: Pick<RoutineRow, "ownerId">) => routine.ownerId === by.id;
/** The owner, or a person (never an agent) who can manage the app. */
const mayStop = (by: User, routine: Pick<RoutineRow, "ownerId">) => isOwner(by, routine) || (by.kind !== "agent" && canManage(by));

async function aiOff(opts: { env?: Env; fetchImpl?: typeof fetch }): Promise<Refused | null> {
  const notReady = await aiNotReady("best", opts);
  return notReady ? { error: ROUTINE_REFUSE.aiOff(AI_WORDS[notReady]) } : null;
}

/** While AI is off, none is made: it could never run. */
export async function createRoutine(db: Db, by: User, input: RoutineInput, opts: { env?: Env; fetchImpl?: typeof fetch; now?: Date } = {}): Promise<Refused | RoutineRow> {
  const values = readRoutine(null, input);
  if ("error" in values) return values;
  const badPlace = await checkPlace(db, values.place);
  if (badPlace) return badPlace;
  const off = await aiOff(opts);
  if (off) return off;
  const now = opts.now ?? new Date();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(studioRoutines)
      .values({ id: newId("srt"), ...values, ownerId: by.id, nextRunAt: nextRunAt(values.schedule, values.timeZone, now), createdBy: by.id })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "studio.routine_created", targetType: "studio_routine", targetId: row!.id, meta: { kind: values.schedule.kind, makes: values.makes } });
    if (values.schedule.kind === "after_meeting") await subscriptionChanged(tx, now);
    return row!;
  });
}

export async function getRoutine(dbx: DbOrTx, id: string): Promise<RoutineRow | null> {
  const [row] = await dbx.select().from(studioRoutines).where(and(eq(studioRoutines.id, id), isNull(studioRoutines.removedAt))).limit(1);
  return row ?? null;
}

/**
 * A manager who is not its owner may only switch it off, never on again: that would start reads as the owner. A
 * switch turned on clears a pause.
 */
export async function updateRoutine(db: Db, by: User, id: string, input: RoutineInput, opts: { now?: Date } = {}): Promise<Refused | RoutineRow> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(studioRoutines).where(and(eq(studioRoutines.id, id), isNull(studioRoutines.removedAt))).for("update").limit(1);
    if (!current) return { error: ROUTINE_REFUSE.notFound };
    if (!mayStop(by, current)) return { error: ROUTINE_REFUSE.manage };
    if (input.on !== undefined && typeof input.on !== "boolean") return { error: ROUTINE_REFUSE.on };
    if (!isOwner(by, current)) {
      const others = (Object.keys(input) as Array<keyof RoutineInput>).filter((k) => k !== "on" && input[k] !== undefined);
      if (others.length || input.on !== false) return { error: ROUTINE_REFUSE.ownerOnly };
    }
    const values = readRoutine(current, input);
    if ("error" in values) return values;
    if (input.place !== undefined || input.makes !== undefined) {
      const badPlace = await checkPlace(tx, values.place);
      if (badPlace) return badPlace;
    }
    const on = input.on === undefined ? current.on : (input.on as boolean);
    const fields = (Object.keys(values) as Array<keyof Values>).filter((k) => JSON.stringify(values[k]) !== JSON.stringify(current[k]));
    if (!fields.length && on === current.on) return current;
    const now = opts.now ?? new Date();
    const scheduleChanged = fields.includes("schedule") || fields.includes("timeZone");
    const [row] = await tx
      .update(studioRoutines)
      .set({
        ...values,
        on,
        ...(on && !current.on ? { pausedReason: null, failingSince: null } : {}),
        ...(scheduleChanged || (on && !current.on) ? { nextRunAt: nextRunAt(values.schedule, values.timeZone, now) } : {}),
        updatedAt: now,
      })
      .where(eq(studioRoutines.id, id))
      .returning();
    if (fields.length) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "studio.routine_changed", targetType: "studio_routine", targetId: id, meta: { fields: fields.join(",") } });
    if (on !== current.on) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "studio.routine_switched", targetType: "studio_routine", targetId: id, meta: { on } });
    if (current.schedule.kind === "after_meeting" || values.schedule.kind === "after_meeting") await subscriptionChanged(tx, now);
    return row!;
  });
}

/** Its drafts stay its owner's. */
export async function removeRoutine(db: Db, by: User, id: string): Promise<Refused | RoutineRow> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(studioRoutines).where(and(eq(studioRoutines.id, id), isNull(studioRoutines.removedAt))).for("update").limit(1);
    if (!current) return { error: ROUTINE_REFUSE.notFound };
    if (!mayStop(by, current)) return { error: ROUTINE_REFUSE.manage };
    const [row] = await tx.update(studioRoutines).set({ removedAt: new Date(), on: false, updatedAt: new Date() }).where(eq(studioRoutines.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "studio.routine_removed", targetType: "studio_routine", targetId: id });
    if (current.schedule.kind === "after_meeting") await subscriptionChanged(tx);
    return row!;
  });
}

/** Only its owner: a run reads as the owner. */
export async function runRoutineNow(db: Db, by: User, id: string, opts: { env?: Env; fetchImpl?: typeof fetch; now?: Date } = {}): Promise<Refused | { routine: RoutineRow; slot: string }> {
  const routine = await getRoutine(db, id);
  if (!routine) return { error: ROUTINE_REFUSE.notFound };
  if (!isOwner(by, routine)) return { error: mayStop(by, routine) ? ROUTINE_REFUSE.ownerOnly : ROUTINE_REFUSE.manage };
  if (routine.pausedReason) return { error: ROUTINE_REFUSE.paused };
  const off = await aiOff(opts);
  if (off) return off;
  const slot = `person:${(opts.now ?? new Date()).toISOString()}`;
  const queued = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`studio.run_now:${id}`}))`);
    const [waiting] = await tx
      .select({ id: jobOutbox.id })
      .from(jobOutbox)
      .where(and(eq(jobOutbox.kind, "studio.routine_run"), inArray(jobOutbox.status, ["pending", "running"]), sql`${jobOutbox.payload}->>'routineId' = ${id}`))
      .limit(1);
    const [running] = await tx.select({ id: studioRuns.id }).from(studioRuns).where(and(eq(studioRuns.routineId, id), isNull(studioRuns.finishedAt), gte(studioRuns.startedAt, new Date(Date.now() - RUN_STALE_MS)))).limit(1);
    if (waiting || running) return false;
    await enqueueJob(tx, "studio.routine_run", { routineId: id, trigger: "person", slot }, { idempotencyKey: `studio.routine:${id}:${slot}` });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "studio.routine_run_asked", targetType: "studio_routine", targetId: id });
    return true;
  });
  return queued ? { routine, slot } : { error: ROUTINE_REFUSE.running };
}

export const mayStopRoutine = (viewer: User, routine: Pick<RoutineRow, "ownerId">): boolean => mayStop(viewer, routine);

/** Never its brief, sources, pages, title words or runs. */
export function routineSeenByOthers(r: RoutineRow, ownerName: string, viewer: User): { id: string; name: string; ownerName: string; when: string; on?: boolean; nextRunAt: Date | null } {
  return {
    id: r.id,
    name: r.name,
    ownerName,
    when: whenWords(r.schedule, r.timeZone, { owner: false }),
    nextRunAt: r.schedule.kind === "after_meeting" ? null : r.nextRunAt,
    ...(mayStop(viewer, r) ? { on: r.on } : {}),
  };
}

/** Its worker died: its job, run again, ends it as failed. */
export const RUN_STALE_MS = 15 * 60_000;

export async function listRoutines(dbx: DbOrTx, viewer: Pick<User, "id">): Promise<Array<RoutineRow & { ownerName: string; lastRun: RunRow | null }>> {
  const rows = await dbx
    .select({ r: studioRoutines, ownerName: users.name })
    .from(studioRoutines)
    .innerJoin(users, eq(users.id, studioRoutines.ownerId))
    .where(isNull(studioRoutines.removedAt))
    .orderBy(sql`CASE WHEN ${studioRoutines.ownerId} = ${viewer.id} THEN 0 ELSE 1 END`, asc(studioRoutines.name));
  const out = [];
  for (const { r, ownerName } of rows) out.push({ ...r, ownerName, lastRun: (await lastRuns(dbx, r.id, 1))[0] ?? null });
  return out;
}

export async function lastRuns(dbx: DbOrTx, routineId: string, limit = 10): Promise<RunRow[]> {
  return dbx.select().from(studioRuns).where(eq(studioRuns.routineId, routineId)).orderBy(desc(studioRuns.startedAt)).limit(limit);
}

export async function enqueueStudioTickOnBoot(dbx: DbOrTx): Promise<void> {
  await enqueueChainOnBoot(dbx, "studio.tick", "studio.tick:boot");
}

/**
 * One run queued per slot and the next time moved on, in one transaction with the rows locked: however many workers
 * tick, a slot runs once.
 */
export async function runStudioTick(db: Db, jobId: string, now: Date = new Date()): Promise<number> {
  await enqueueNextRun(db, "studio.tick", jobId, new Date(now.getTime() + STUDIO_TICK_MS));
  // Once an hour, Admin is asked again (a rotated secret mends itself).
  if (now.getUTCMinutes() < STUDIO_TICK_MS / 60_000) await resubscribe(db, now);
  await pollReleases(db, now).catch((err) => console.warn(`[studio] reading releases in Corsac failed: ${err instanceof Error ? err.message : String(err)}`));
  return db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(studioRoutines)
      .where(and(eq(studioRoutines.on, true), isNull(studioRoutines.removedAt), isNull(studioRoutines.pausedReason), lte(studioRoutines.nextRunAt, now)))
      .for("update", { skipLocked: true });
    for (const r of due) {
      const slot = r.nextRunAt!.toISOString();
      await enqueueJob(tx, "studio.routine_run", { routineId: r.id, trigger: "schedule", slot }, { idempotencyKey: `studio.routine:${r.id}:${slot}` });
      await tx.update(studioRoutines).set({ nextRunAt: nextRunAt(r.schedule, r.timeZone, new Date(Math.max(now.getTime(), r.nextRunAt!.getTime()))) }).where(eq(studioRoutines.id, r.id));
    }
    return due.length;
  });
}

/** How far before a meeting's end its start is looked for first. */
const MEETING_WINDOW_MS = 4 * 3_600_000;
/** Only when the first answer held everything and still not this meeting. */
const MEETING_WIDER_MS = 24 * 3_600_000;

/**
 * The meeting is found with finds only, never a read, as each routine owner. A run is queued, keyed by the meeting,
 * only for a routine whose words the title holds, and only that run reads the meeting: one no routine wants is never
 * read at all. Every find is as a person, so owners are never shared. An owner whose say-so Admin refuses gets runs
 * without a title, and each says why it read nothing. An event with no time finds nothing.
 */
export async function queueMeetingRuns(db: Db, meetingId: string, endedAt: Date | null, opts: MaterialOptions = {}): Promise<number> {
  if (!materialOn(opts.env)) return 0;
  if (!endedAt || Number.isNaN(endedAt.getTime())) {
    console.warn(`[studio] a meeting-ended event carried no time, so meeting ${meetingId} is not looked up and no routine runs for it`);
    return 0;
  }
  const routines = await db
    .select({ id: studioRoutines.id, schedule: studioRoutines.schedule, ownerId: studioRoutines.ownerId })
    .from(studioRoutines)
    .where(and(eq(studioRoutines.on, true), isNull(studioRoutines.removedAt), isNull(studioRoutines.pausedReason)));
  const byOwner = new Map<string, Array<{ id: string; titleHas: string }>>();
  for (const r of routines) if (r.schedule.kind === "after_meeting") byOwner.set(r.ownerId, [...(byOwner.get(r.ownerId) ?? []), { id: r.id, titleHas: r.schedule.title_has }]);
  const wanted = `recall:meeting/${meetingId}`;
  let n = 0;
  for (const [ownerId, theirs] of byOwner) {
    let title: string | undefined;
    let refused = false;
    // A wider window only when the first answer was not cut: a cut answer is full of newer meetings, and widening adds
    // only older ones.
    for (const words of [...new Set(theirs.map((r) => r.titleHas.toLowerCase()))]) {
      for (const before of [MEETING_WINDOW_MS, MEETING_WIDER_MS]) {
        const found = await findMaterial({ id: ownerId }, { kinds: ["meeting"], q: words, since: new Date(endedAt.getTime() - before), limit: SUITE_FIND_MAX }, { ...opts, presence: UNATTENDED });
        refused = found.unavailable.some((u) => u.why === "not_allowed");
        title = found.items.find((m) => m.id === wanted)?.title;
        if (refused || title !== undefined || found.items.length >= SUITE_FIND_MAX) break;
      }
      if (refused || title !== undefined) break;
    }
    if (title === undefined && !refused) continue;
    for (const r of theirs) {
      if (title !== undefined && !title.toLowerCase().includes(r.titleHas.toLowerCase())) continue;
      await enqueueJob(db, "studio.routine_run", { routineId: r.id, trigger: "meeting", slot: `meeting:${meetingId}`, meetingId, ...(title !== undefined ? { meetingTitle: title } : {}) }, { idempotencyKey: `studio.routine:${r.id}:meeting:${meetingId}` });
      n += 1;
    }
  }
  return n;
}

/**
 * Under a lock per routine, so two meetings ending together cannot both pass the last place. Today's runs that
 * drafted or failed count, and so does one already past this point.
 */
async function takeDailyPlace(db: Db, routine: RoutineRow & { schedule: { kind: "after_meeting"; daily_cap: number } }, runId: string, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`studio.routine_cap:${routine.id}`}))`);
    if ((await draftsToday(tx, routine, runId, now)) >= routine.schedule.daily_cap) return false;
    await tx.update(studioRuns).set({ reason: COUNTED }).where(eq(studioRuns.id, runId));
    return true;
  });
}

/** It holds its place until it finishes. */
const COUNTED = "counted";

export interface RunOptions extends MaterialOptions {
  now?: Date;
}

async function draftsToday(dbx: DbOrTx, routine: RoutineRow, runId: string, now: Date): Promise<number> {
  const local = new Intl.DateTimeFormat("en-CA", { timeZone: routine.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const [row] = await dbx
    .select({ n: sql<number>`count(*)::int` })
    .from(studioRuns)
    .where(
      and(
        eq(studioRuns.routineId, routine.id),
        eq(studioRuns.trigger, "meeting"),
        sql`(${studioRuns.outcome} IN ('drafted', 'failed') OR (${studioRuns.outcome} IS NULL AND ${studioRuns.reason} = ${COUNTED}))`,
        ne(studioRuns.id, runId),
        sql`(${studioRuns.startedAt} AT TIME ZONE ${routine.timeZone})::date = ${local}::date`,
      ),
    );
  return row?.n ?? 0;
}

/**
 * The run is recorded once per slot: a second delivery finds it and stops. An owner who can no longer use the app
 * pauses it; AI not ready records `off` and tells the owner once a streak, and it stays on.
 */
export async function runRoutine(
  db: Db,
  payload: { routineId: string; trigger: "schedule" | "meeting" | "person"; slot: string; meetingId?: string; meetingTitle?: string },
  opts: RunOptions = {},
): Promise<RunOutcome | "already" | "nothing"> {
  const now = opts.now ?? new Date();
  const [run] = await db.insert(studioRuns).values({ id: newId("srn"), routineId: payload.routineId, trigger: payload.trigger, slot: payload.slot, startedAt: now }).onConflictDoNothing().returning();
  if (!run) {
    // Cut off long ago (its worker died): its job, run again, ends it as failed.
    const [cut] = await db
      .update(studioRuns)
      .set({ outcome: "failed", reason: "interrupted", finishedAt: now })
      .where(and(eq(studioRuns.routineId, payload.routineId), eq(studioRuns.slot, payload.slot), isNull(studioRuns.finishedAt), lte(studioRuns.startedAt, new Date(now.getTime() - RUN_STALE_MS))))
      .returning();
    return cut ? "failed" : "already";
  }
  const finish = async (outcome: RunOutcome, extra: { reason?: string; draftId?: string; usage?: RunRow["usage"] } = {}) => {
    await db.update(studioRuns).set({ outcome, finishedAt: new Date(), reason: extra.reason ?? null, draftId: extra.draftId ?? null, usage: extra.usage ?? null }).where(eq(studioRuns.id, run.id));
    return outcome;
  };
  try {
    return await runOnce(db, run, payload, finish, opts, now);
  } catch (err) {
    // Whatever threw, the run ends, never left open.
    console.warn("[studio] routine run failed:", err instanceof Error ? err.message : "unknown");
    return finish("failed", { reason: "error" });
  }
}

type Finish = (outcome: RunOutcome, extra?: { reason?: string; draftId?: string; usage?: RunRow["usage"] }) => Promise<RunOutcome>;

async function runOnce(
  db: Db,
  run: RunRow,
  payload: { routineId: string; trigger: "schedule" | "meeting" | "person"; slot: string; meetingId?: string; meetingTitle?: string },
  finish: Finish,
  opts: RunOptions,
  now: Date,
): Promise<RunOutcome | "nothing"> {
  const routine = await getRoutine(db, payload.routineId);
  if (!routine || !routine.on) return finish("skipped", { reason: routine ? "switched_off" : "removed" });
  if (routine.pausedReason) return finish("skipped", { reason: "paused" });
  // The owner's standing say-so in Foxden Admin decides.
  const reads: MaterialOptions = { ...opts, presence: UNATTENDED };
  const [owner] = await db.select().from(users).where(eq(users.id, routine.ownerId)).limit(1);
  if (!owner || !(await decideAccess(owner.id)).allow) {
    await db.transaction(async (tx) => {
      const [paused] = await tx.update(studioRoutines).set({ pausedReason: "owner_gone", updatedAt: now }).where(and(eq(studioRoutines.id, routine.id), isNull(studioRoutines.pausedReason))).returning();
      if (!paused) return;
      await writeAudit(tx, { actor: { type: "system" }, action: "studio.routine_paused", targetType: "studio_routine", targetId: routine.id, meta: { why: "owner_gone" } });
      await tellManagers(tx, { topic: "trouble", tone: "warning", title: `A routine is paused: ${routine.name}`, body: "Its owner can no longer use the app. Give it to someone else by making it again, or remove it.", href: `/studio?routine=${routine.id}` });
    });
    return finish("skipped", { reason: "owner_gone" });
  }
  const failing = async (reason: string) => {
    const [first] = await db.update(studioRoutines).set({ failingSince: now }).where(and(eq(studioRoutines.id, routine.id), isNull(studioRoutines.failingSince))).returning();
    if (first) await tellPerson(db, owner.kind === "person" ? owner.id : null, { topic: "trouble", tone: "warning", title: `A routine could not draft: ${routine.name}`, body: reason, href: `/studio?routine=${routine.id}` });
  };
  const notReady = await aiNotReady("best", opts);
  if (notReady) {
    await failing(AI_WORDS[notReady]);
    return finish("off", { reason: notReady });
  }

  const since = routine.lastRunAt ?? routine.createdAt;
  const leftOut: string[] = [];
  let materialIds: string[] = [];
  let nothingNew = false;
  const notAllowed = async () => {
    await failing(ROUTINE_COPY.noStandingGrant);
    return finish("skipped", { reason: "no_standing_grant" });
  };
  const reading = materialOn();
  if (!reading) {
    // Material off on this server: a meeting starts nothing, and a scheduled run drafts from its brief and its start.
    if (payload.trigger === "meeting") {
      await db.delete(studioRuns).where(eq(studioRuns.id, run.id));
      return "nothing";
    }
  } else if (payload.trigger === "meeting" && routine.schedule.kind === "after_meeting") {
    // The routine's own conditions first, then only titles: no transcript is pulled for a meeting it will not use.
    if (!(await takeDailyPlace(db, routine as RoutineRow & { schedule: { kind: "after_meeting"; daily_cap: number } }, run.id, now))) return finish("limit", { reason: "daily_cap" });
    const meetingId = `recall:meeting/${payload.meetingId}`;
    // A run queued without a title asks for titles itself.
    let title = payload.meetingTitle;
    if (title === undefined) {
      const titled = await findMaterial(owner, { kinds: ["meeting"], q: routine.schedule.title_has, since: new Date(now.getTime() - 2 * 86_400_000) }, reads);
      if (titled.unavailable.some((u) => u.why === "not_allowed")) return notAllowed();
      title = titled.items.find((m) => m.id === meetingId)?.title;
    }
    if (title === undefined || !title.toLowerCase().includes(routine.schedule.title_has.toLowerCase())) {
      await db.delete(studioRuns).where(eq(studioRuns.id, run.id));
      return "nothing";
    }
    materialIds = [meetingId];
  } else {
    const kinds = [...(routine.material.calls ? (["call"] as const) : []), ...(routine.material.meetings ? (["meeting"] as const) : [])];
    // A routine with only pages still asks once, for titles: the owner's say-so decides before anything is read.
    const found = await findMaterial(owner, { kinds: kinds.length ? kinds : ["page"], since, ...(kinds.length ? {} : { limit: 1 }) }, reads);
    if (found.unavailable.some((u) => u.why === "not_allowed")) return notAllowed();
    if (kinds.length) {
      const room = Math.max(0, 5 - routine.material.pages.length);
      materialIds = found.items.slice(0, room).map((m) => m.id);
      const more = found.items.slice(room);
      if (more.length) leftOut.push(`and ${more.length} more ${more.length === 1 ? "piece" : "pieces"}: the studio reads five at a time`);
      nothingNew = found.items.length === 0;
    } else nothingNew = routine.material.pages.length === 0;
  }
  materialIds = reading ? [...materialIds, ...routine.material.pages].slice(0, 5) : [];

  let startFrom: { campaign_id: string } | { template_id: string } | undefined;
  if (routine.startFrom?.kind === "template") {
    const [t] = await db.select({ id: templates.id }).from(templates).where(and(eq(templates.id, routine.startFrom.id), isNull(templates.archivedAt))).limit(1);
    if (t) startFrom = { template_id: t.id };
  } else if (routine.startFrom?.kind === "last_campaign") {
    const [c] = await db.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.topicId, routine.startFrom.topic_id), eq(campaigns.state, "sent"), onlyCampaigns())).orderBy(desc(campaigns.finishedAt)).limit(1);
    if (c) startFrom = { campaign_id: c.id };
  }

  // The run's own id is the ask's, at Admin and under the person's cap. A second delivery stops at the run row above,
  // so the model is asked once.
  const as = { via: "routine" as const, routine: { id: routine.id, owner }, ...reads };
  const requestId = `run-${run.id}`;
  let made: Awaited<ReturnType<typeof createDraft>>;
  if (routine.makes === "post") {
    const place = routine.place;
    if (place && "series_id" in place) {
      const gaps = await seriesGapDays(db, place.series_id, routine.timeZone, now, 14);
      const first = gaps[0];
      if (!first) return finish("skipped", { reason: "series_full" });
      made = await createPostDraft(db, owner, { brief: routine.brief, materialIds, seriesId: place.series_id, day: first.day, timeZone: routine.timeZone, requestId }, as);
    } else {
      const wanted = place && "account_ids" in place ? place.account_ids : [];
      const live = wanted.length ? await db.select({ id: socialAccounts.id }).from(socialAccounts).where(and(inArray(socialAccounts.id, wanted), eq(socialAccounts.state, "connected"))) : [];
      if (!live.length) {
        await failing(RUN_WORDS["skipped:no_accounts"]!);
        return finish("skipped", { reason: "no_accounts" });
      }
      made = await createPostDraft(db, owner, { brief: routine.brief, materialIds, accountIds: live.map((a) => a.id), requestId }, as);
    }
  } else if (routine.makes === "page") {
    const formId = routine.place && "form_id" in routine.place ? routine.place.form_id : null;
    made = await createPageDraft(db, owner, { brief: routine.brief, materialIds, ...(formId ? { formId } : {}), requestId }, as);
  } else made = await createDraft(db, owner, { brief: routine.brief, materialIds, startFrom, requestId }, as);
  if ("error" in made) {
    await failing(made.error);
    return finish("failed", { reason: "unknown" in made ? "no_answer" : "draft_refused" });
  }
  if (leftOut.length) await db.execute(sql`UPDATE studio_drafts SET left_out = left_out || ${JSON.stringify(leftOut.map((why) => ({ why })))}::jsonb WHERE id = ${made.id}`);
  await db.update(studioRoutines).set({ lastRunAt: now, failingSince: null }).where(eq(studioRoutines.id, routine.id));
  return finish("drafted", { draftId: made.id, usage: made.usage ?? null, ...(nothingNew ? { reason: "nothing_new" } : {}) });
}
