import { createHash } from "node:crypto";
import { GROWTH_TIMELINE_MAX_EVENTS, type GrowthTaskEvent } from "@codefox/shared/contracts/growth-fennec.ts";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { journeyFennecTasks, journeys } from "@/lib/db/schema";
import { askFennec, tellFennec, type FennecTrouble } from "@/lib/fennec/client";
import { contactsChanged } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { linked } from "@/lib/fennec/state";
import { tellManagers } from "@/lib/notifications/tell";

/**
 * A batch is named by a hash of every row it carries, and Fennec makes one task per row however often it is
 * delivered. Only to a Fennec whose contacts answer lists `task` among its timeline kinds: an older one would refuse
 * the batch.
 */

export const TASK_BATCH = GROWTH_TIMELINE_MAX_EVENTS;
export const TASK_GIVE_UP_MS = 24 * 3_600_000;
const MAX_BATCHES = 20;

export function fillTaskFields(text: string, v: { firstName: string | null; lastName: string | null; email: string; company: string | null; journey: string }): string {
  const values: Record<string, string> = { first_name: v.firstName ?? "", last_name: v.lastName ?? "", email: v.email, company: v.company ?? "", journey: v.journey };
  return text.replace(/\{(first_name|last_name|email|company|journey)\}/g, (_, k: string) => values[k] ?? "").replace(/[ \t]{2,}/g, " ").trim();
}

/** Null while it cannot be asked. */
let takes: { at: number; yes: boolean } | null = null;
export async function fennecTakesTasks(): Promise<boolean | null> {
  if (!linked()) return false;
  if (takes && Date.now() - takes.at < 10 * 60_000) return takes.yes;
  // Asked of an id no contact has, so the answer carries the kinds and nobody's data.
  const asked = await askFennec(contactsChanged, { ids: ["timeline-kinds-check"] });
  if (!asked.ok) return null;
  takes = { at: Date.now(), yes: (asked.data.timelineKinds ?? []).includes("task") };
  return takes.yes;
}

export interface TasksDelivered {
  state: "done" | "off" | "older_fennec" | "trouble" | "more";
  sent: number;
  failed: number;
  why?: FennecTrouble;
}

/**
 * Fennec takes a batch id once, so a retry that carries another row (one a late move committed) must be another
 * batch, never answered as the first.
 */
export const batchIdOf = (ids: readonly string[]): string => `jft_${createHash("sha256").update([...ids].sort().join("\n")).digest("hex").slice(0, 40)}`;

async function settleRuns(dbx: DbOrTx, ids: readonly string[], outcome: "done" | "failed", now: Date): Promise<void> {
  if (!ids.length) return;
  await dbx.execute(sql`
    UPDATE journey_step_runs r SET outcome = ${outcome}, detail = ${outcome === "failed" ? "fennec_refused" : null}, finished_at = ${now.toISOString()}
    FROM journey_fennec_tasks t
    WHERE t.id IN ${[...ids]} AND r.enrolment_id = t.enrolment_id AND r.step_id = t.step_id AND r.outcome = 'queued'`);
}

export async function deliverFennecTasks(db: Db, now: Date = new Date()): Promise<TasksDelivered> {
  const out: TasksDelivered = { state: "done", sent: 0, failed: 0 };
  if (!linked()) return { ...out, state: "off" };
  const [waiting] = await db.select({ id: journeyFennecTasks.id }).from(journeyFennecTasks).where(eq(journeyFennecTasks.state, "queued")).limit(1);
  if (!waiting) return out;
  const takesTasks = await fennecTakesTasks();
  if (takesTasks === false) return { ...out, state: "older_fennec" };
  const base = env().BASE_URL.replace(/\/+$/, "");
  for (let i = 0; i < MAX_BATCHES; i++) {
    const rows = await db
      .select({ t: journeyFennecTasks, journeyName: journeys.name })
      .from(journeyFennecTasks)
      .innerJoin(journeys, eq(journeys.id, journeyFennecTasks.journeyId))
      .where(eq(journeyFennecTasks.state, "queued"))
      .orderBy(journeyFennecTasks.queuedAt, journeyFennecTasks.id)
      .limit(TASK_BATCH);
    if (!rows.length) return out;
    const events: GrowthTaskEvent[] = rows.map(({ t, journeyName }) => ({
      kind: "task",
      contactId: t.fennecContactId,
      taskRef: t.id,
      at: t.queuedAt.toISOString(),
      journeyId: t.journeyId,
      journeyName: journeyName.trim() || "A journey",
      url: `${base}/journeys/${encodeURIComponent(t.journeyId)}?step=${encodeURIComponent(t.stepId)}`,
      title: t.title,
      body: t.body,
      dueBusinessDays: t.dueBusinessDays,
      assignEmail: t.assignEmail,
    }));
    const ids = rows.map((r) => r.t.id);
    const asked = takesTasks === null ? { ok: false as const, why: "unreachable" as FennecTrouble } : await tellFennec({ batchId: batchIdOf(ids), events });
    if (!asked.ok) {
      await refused(db, ids, asked.why, now, out);
      return { ...out, state: "trouble", why: asked.why };
    }
    await db.transaction(async (tx) => {
      await tx.update(journeyFennecTasks).set({ state: "sent", sentAt: now, attempts: sql`${journeyFennecTasks.attempts} + 1`, lastError: null }).where(and(inArray(journeyFennecTasks.id, ids), eq(journeyFennecTasks.state, "queued")));
      await settleRuns(tx, ids, "done", now);
    });
    out.sent += ids.length;
    if (rows.length < TASK_BATCH) return out;
  }
  return { ...out, state: "more" };
}

async function refused(db: Db, ids: readonly string[], why: FennecTrouble, now: Date, out: TasksDelivered): Promise<void> {
  // `why` is kept on each row (last_error), never shown to a person as a word of code.
  await db.transaction(async (tx) => {
    await tx.update(journeyFennecTasks).set({ attempts: sql`${journeyFennecTasks.attempts} + 1`, lastError: why }).where(inArray(journeyFennecTasks.id, [...ids]));
    const old = await tx
      .update(journeyFennecTasks)
      .set({ state: "failed" })
      .where(and(inArray(journeyFennecTasks.id, [...ids]), eq(journeyFennecTasks.state, "queued"), lt(journeyFennecTasks.queuedAt, new Date(now.getTime() - TASK_GIVE_UP_MS))))
      .returning({ id: journeyFennecTasks.id });
    if (!old.length) return;
    await settleRuns(tx, old.map((o) => o.id), "failed", now);
    out.failed += old.length;
    await tellManagers(tx, {
      topic: "trouble",
      tone: "warning",
      title: "Tasks a journey asked for did not reach Fennec",
      body: `Fennec did not take them for a day, so ${old.length === 1 ? "one task was" : `${old.length} tasks were`} not made. The journey's Task in Fennec step lists them.`,
      href: "/journeys",
      groupKey: "journeys:fennec_tasks:failed",
    });
  });
}

export async function fennecTasksWaiting(dbx: DbOrTx): Promise<boolean> {
  if (!linked()) return false;
  const [row] = await dbx.select({ id: journeyFennecTasks.id }).from(journeyFennecTasks).where(eq(journeyFennecTasks.state, "queued")).limit(1);
  return Boolean(row);
}
