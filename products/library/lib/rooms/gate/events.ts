/**
 * What a source outside Library tells the gate (design §11.4): an event (a webhook,
 * an outbox delivery) or the answer to a reconciliation's read, folded into the step's state in
 * `gate_states`. The state is derived from these alone, never set by hand.
 *
 * - **Every event is kept once, by its own id** (`gate_events`, unique per step and source): a duplicate
 *   changes nothing.
 * - **An older fact never undoes a newer state.** A fact moves the state only when it is newer than the
 *   one the state was set by; at the same instant a closing fact wins, so a tie fails closed. An event is
 *   as old as the source says it is; a read is as old as the moment it began, since the source's answer
 *   holds everything it knew by then.
 * - **A fact that moves the state confirms it** (`confirmed_at`), whether it changes it or repeats it, and
 *   clears the failures a reconciliation counted. A failed read is counted and confirms nothing.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { gateEvents, gateStates, roomEvents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { SourceFact, StateRow, StepRow } from "./steps/step";

/** Whose state it is: a step's for everyone (`inviteeId` null), or for one invitee. */
export interface StateTarget {
  step: Pick<StepRow, "id" | "organisationId" | "roomId">;
  inviteeId: string | null;
}

export type Folded = "applied" | "older" | "duplicate";

/** The state row for a target, made empty if there is none, locked for the rest of the transaction. */
async function lockState(tx: DbOrTx, t: StateTarget): Promise<StateRow> {
  await tx
    .insert(gateStates)
    .values({ id: newId("gss"), organisationId: t.step.organisationId, roomId: t.step.roomId, stepId: t.step.id, inviteeId: t.inviteeId })
    .onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(gateStates)
    .where(and(eq(gateStates.stepId, t.step.id), t.inviteeId ? eq(gateStates.inviteeId, t.inviteeId) : isNull(gateStates.inviteeId)))
    .for("update");
  return row!;
}

/** Whether a fact at `at` moves a state set at `was`: newer moves it; the same instant moves it only to closed. */
export const moves = (state: Pick<StateRow, "sourceAt" | "done">, fact: { at: Date; done: boolean }) =>
  !state.sourceAt || fact.at > state.sourceAt || (fact.at.getTime() === state.sourceAt.getTime() && state.done && !fact.done);

/**
 * Folds one fact into a target's state, in its own transaction. `event` names an event's source and its
 * id there (it is kept once); a read has none. `at` is when the source says it became so.
 */
export async function applyFact(
  db: DbOrTx,
  t: StateTarget,
  fact: SourceFact & { at: Date },
  event?: { source: string; id: string; data?: Record<string, unknown> },
  now = new Date(),
): Promise<Folded> {
  return db.transaction(async (tx) => {
    const state = await lockState(tx, t);
    const applies = moves(state, fact);
    if (event) {
      const [kept] = await tx
        .insert(gateEvents)
        .values({
          id: newId("gev"),
          organisationId: t.step.organisationId,
          roomId: t.step.roomId,
          stepId: t.step.id,
          inviteeId: t.inviteeId,
          source: event.source,
          sourceId: event.id,
          done: fact.done,
          occurredAt: fact.at,
          receivedAt: now,
          applied: applies,
          data: event.data ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: gateEvents.id });
      if (!kept) return "duplicate";
    }
    // A read is a reconciliation tried, whatever it found.
    if (!event) await tx.update(gateStates).set({ attemptedAt: now }).where(eq(gateStates.id, state.id));
    if (!applies) return "older";
    await tx
      .update(gateStates)
      .set({ done: fact.done, why: fact.why ?? null, sourceRef: fact.ref ?? state.sourceRef, sourceAt: fact.at, confirmedAt: now, failures: 0, lastError: null, lastErrorAt: null })
      .where(eq(gateStates.id, state.id));
    if (state.done !== fact.done || !state.sourceAt)
      await tx.insert(roomEvents).values({
        id: newId("rev"),
        organisationId: t.step.organisationId,
        roomId: t.step.roomId,
        inviteeId: t.inviteeId,
        kind: fact.done ? "gate.step-done" : "gate.step-undone",
        data: { stepId: t.step.id, why: fact.why ?? null, source: event?.source ?? "read" },
        at: now,
      });
    return "applied";
  });
}

/** A reconciliation that did not get an answer: counted, with why, and nothing about the state confirmed. */
export async function recordFailure(db: DbOrTx, t: StateTarget, error: string, now = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const state = await lockState(tx, t);
    await tx
      .update(gateStates)
      .set({ attemptedAt: now, failures: sql`${gateStates.failures} + 1`, lastError: error.slice(0, 300), lastErrorAt: now })
      .where(eq(gateStates.id, state.id));
  });
}
