/**
 * A lost void event must still lock the room, and a source that cannot be reached means locked. A state
 * not done yet counts as confirmed for `PENDING_FRESH_MS` only: it is the one about to change, and a
 * visitor waiting on it asks again every 15 seconds. A read's answer is a fact as of the moment it began,
 * so an event that arrived meanwhile is never undone by it.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { gateSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { gateStates, gateSteps, rooms } from "@/lib/db/schema";
import type { RoomRow } from "@/lib/rooms/rooms";
import { applyFact, recordFailure } from "./events";
import { kindOf, STEPS, type AnyKind } from "./steps";
import type { StateRow, StepRow } from "./steps/step";

export type Outcome = "ok" | "unavailable" | "unconfirmed";

export interface ReconcileTarget {
  step: StepRow;
  kind: AnyKind;
  inviteeId: string | null;
}

export const targetKey = (stepId: string, inviteeId: string | null) => `${stepId}:${inviteeId ?? ""}`;

const TIMED_OUT = Symbol("timed out");

/** How long a state not done yet counts as confirmed on a visitor's view: one source read per step per half minute, however many are waiting. */
const PENDING_FRESH_MS = 30_000;

/** Reads one target's source and folds the answer in: ok, unavailable (it threw), or unconfirmed (no answer before `deadline`). */
async function readOne(db: DbOrTx, room: RoomRow, t: ReconcileTarget, state: StateRow | null, deadline: number): Promise<Outcome> {
  const source = t.kind.source!;
  const startedAt = new Date();
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(TIMED_OUT);
    }, Math.max(0, deadline - Date.now()));
  });
  const target = { step: t.step, inviteeId: t.inviteeId };
  try {
    const reading = source.read({ db, room, step: t.step, inviteeId: t.inviteeId, state, signal: abort.signal });
    // Past the deadline its answer, or its refusal, no longer matters.
    reading.catch(() => {});
    const fact = await Promise.race([reading, late]);
    if (fact === TIMED_OUT) {
      await recordFailure(db, target, `${source.name} did not answer within the budget`);
      return "unconfirmed";
    }
    await applyFact(db, target, { done: fact.done, why: fact.why ?? null, ref: fact.ref ?? null, at: startedAt });
    return "ok";
  } catch (err) {
    if (abort.signal.aborted) {
      await recordFailure(db, target, `${source.name} did not answer within the budget`);
      return "unconfirmed";
    }
    await recordFailure(db, target, `${source.name}: ${err instanceof Error ? err.message : String(err)}`);
    return "unavailable";
  } finally {
    clearTimeout(timer);
  }
}

/** A gap is a state that is missing, or last confirmed longer ago than `everyMs`. */
export async function reconcileGaps(
  db: DbOrTx,
  room: RoomRow,
  targets: ReconcileTarget[],
  opts: { budgetMs?: number; everyMs?: number; now?: Date } = {},
): Promise<Map<string, Outcome>> {
  const out = new Map<string, Outcome>();
  if (!targets.length) return out;
  const settings = gateSettings();
  const budgetMs = opts.budgetMs ?? settings.budgetMs;
  const everyMs = opts.everyMs ?? settings.reconcileEveryMs;
  const now = opts.now ?? new Date();
  const states = await db
    .select()
    .from(gateStates)
    .where(inArray(gateStates.stepId, [...new Set(targets.map((t) => t.step.id))]));
  const deadline = Date.now() + budgetMs;
  await Promise.all(
    targets.map(async (t) => {
      const key = targetKey(t.step.id, t.inviteeId);
      const state = states.find((s) => s.stepId === t.step.id && s.inviteeId === t.inviteeId) ?? null;
      const fresh = state?.confirmedAt && now.getTime() - state.confirmedAt.getTime() < (state.done ? everyMs : Math.min(everyMs, PENDING_FRESH_MS));
      out.set(key, fresh ? "ok" : await readOne(db, room, t, state, deadline));
    }),
  );
  return out;
}

/** More than half an interval old is due, so every state is confirmed at least once an interval. */
export async function reconcileDue(db: DbOrTx, opts: { kinds?: readonly AnyKind[]; now?: Date; budgetMs?: number; everyMs?: number } = {}): Promise<{ read: number; failed: number }> {
  const settings = gateSettings();
  const kinds = opts.kinds ?? STEPS;
  const everyMs = opts.everyMs ?? settings.reconcileEveryMs;
  const budgetMs = opts.budgetMs ?? settings.budgetMs;
  const now = opts.now ?? new Date();
  const sourced = kinds.filter((k) => k.source && k.connected()).map((k) => k.kind);
  if (!sourced.length) return { read: 0, failed: 0 };
  const due = await db
    .select({ state: gateStates, step: gateSteps, room: rooms })
    .from(gateStates)
    .innerJoin(gateSteps, and(eq(gateSteps.organisationId, gateStates.organisationId), eq(gateSteps.id, gateStates.stepId)))
    .innerJoin(rooms, and(eq(rooms.organisationId, gateStates.organisationId), eq(rooms.id, gateStates.roomId)))
    .where(
      and(
        isNull(gateSteps.removedAt),
        // A deleted room's states are never asked after (0044): its links answer as unknown ones do.
        isNull(rooms.deletedAt),
        inArray(gateSteps.kind, sourced),
        sql`coalesce(${gateStates.confirmedAt}, ${gateStates.createdAt}) < ${new Date(now.getTime() - everyMs / 2).toISOString()}::timestamptz`,
      ),
    )
    .orderBy(asc(sql`coalesce(${gateStates.confirmedAt}, ${gateStates.createdAt})`));
  let failed = 0;
  for (const { state, step, room } of due) {
    const kind = kindOf(kinds, step.kind)!;
    const outcome = await readOne(db, room, { step, kind, inviteeId: state.inviteeId }, state, Date.now() + budgetMs);
    if (outcome !== "ok") failed++;
  }
  return { read: due.length, failed };
}
