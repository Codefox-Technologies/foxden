import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { holdSpans } from "@/lib/db/schema/hold-transfer";
import type { observations } from "@/lib/db/schema/observations";
import { newId } from "@/lib/ids";
import type { Decision } from "./decide";

/**
 * Hold spans (`03` §1.5; SQL 0011): the projection of every hold of the
 * customer's leg, written in the decision that asks for it or applies the
 * provider's confirmation, next to a `hold.*` event.
 *
 * A span OPENS when a hold is requested and CLOSES on the provider's
 * `member.unheld` or when the call ends. It is a proven hold only from its
 * `member.held`: a requested hold the provider never confirmed keeps
 * `held_confirmed_at` NULL, and a confirmation that arrives after the call
 * ended does not reopen anything (`hold.confirmed_after_end`).
 */
export type HoldCause = "agent" | "reattach" | "transfer" | "consult";
/**
 * Founder ruling: a caller is on an agent's hold for at most one
 * hour. An agent-initiated hold open this long takes the call from the agent
 * and puts the caller back in the queue, still held, on the max-wait rails
 * (`capHold`, `hold.ts`).
 */
export const HOLD_CAP_SECONDS = 60 * 60;
type Scope = { tenantId: string; clientId: string; interactionId: string };
type Observation = typeof observations.$inferSelect;
/** What confirms a hold: an applied `member.held`/`member.unheld` observation, or
 * (driver `holdEvidence: read-after-write`, DR G2) a participant read, which has
 * no observation id and no provider time. */
type HoldFact = Pick<Observation, "legId" | "providerTime"> & { id: string | null };
const causedBy = (scope: Scope, fact: HoldFact) => fact.id ? { ...scope, causedByObservationId: fact.id } : scope;

async function openSpan(d: Decision, legId: string) {
  const [span] = await d.tx.select().from(holdSpans).where(and(eq(holdSpans.legId, legId), isNull(holdSpans.closedAt))).for("update");
  return span;
}

export async function spanOnHoldRequested(d: Decision, scope: Scope, legId: string, operationId: string, commandId: string,
  cause: HoldCause, requestedBy: string | null): Promise<void> {
  const open = await openSpan(d, legId);
  if (open) {
    // Convergent: a hold while a hold is open is the same hold. A resume that
    // was requested but not yet confirmed (or failed) is withdrawn by it. An
    // agent's Hold on a re-attach or transfer span adopts it (review 1b I4): it
    // keeps its cause and `requested_at` — the caller has been held since then,
    // so the dial and the 1-hour cap count from there — and its confirmation.
    if (open.unholdOperationId) await d.tx.update(holdSpans).set({ unholdOperationId: null, unholdRequestedAt: null }).where(eq(holdSpans.id, open.id));
    await d.event("hold.requested", { spanId: open.id, cause: open.cause, legId, commandId, operationId, repeated: true,
      ...(cause === "agent" && open.cause !== "agent" ? { adoptedBySessionId: requestedBy } : {}) }, scope);
    return;
  }
  const id = newId("hsp");
  await d.tx.insert(holdSpans).values({ id, ...scope, legId, cause, requestedBySessionId: cause === "agent" ? requestedBy : null,
    holdOperationId: operationId, requestedAt: sql`clock_timestamp()` });
  await d.event("hold.requested", { spanId: id, cause, legId, commandId, operationId, agentSessionId: requestedBy }, scope);
}

export async function spanOnUnholdRequested(d: Decision, scope: Scope, legId: string, operationId: string, commandId: string): Promise<void> {
  const open = await openSpan(d, legId);
  if (!open) return;
  await d.tx.update(holdSpans).set({ unholdOperationId: operationId, unholdRequestedAt: sql`clock_timestamp()` }).where(eq(holdSpans.id, open.id));
  await d.event("hold.resume_requested", { spanId: open.id, cause: open.cause, legId, commandId, operationId }, scope);
}

/** `member.held` for the customer's leg, as applied by the engine (or the read-back that proved it). */
export async function spanOnHeld(d: Decision, obs: HoldFact, scope: Scope): Promise<void> {
  if (!obs.legId) return;
  const [span] = await d.tx.select().from(holdSpans).where(eq(holdSpans.legId, obs.legId)).orderBy(desc(holdSpans.requestedAt)).limit(1).for("update");
  if (!span || span.heldConfirmedAt) return;
  if (span.closedAt) {
    // The call ended before the provider said the hold took. It is not
    // reopened, and the span keeps no confirmation it did not have while live.
    await d.event("hold.confirmed_after_end", { spanId: span.id, legId: obs.legId }, causedBy(scope, obs));
    return;
  }
  await d.tx.update(holdSpans).set({ heldConfirmedAt: sql`clock_timestamp()`, heldAt: obs.providerTime ?? null }).where(eq(holdSpans.id, span.id));
  await d.event("hold.started", { spanId: span.id, cause: span.cause, legId: obs.legId, heldAt: obs.providerTime?.toISOString() ?? null },
    causedBy(scope, obs));
}

/** `member.unheld` for the customer's leg: the open span closes. */
export async function spanOnUnheld(d: Decision, obs: HoldFact, scope: Scope): Promise<void> {
  if (!obs.legId) return;
  const open = await openSpan(d, obs.legId);
  if (!open) return;
  const [row] = await d.tx.update(holdSpans).set({ unheldConfirmedAt: sql`clock_timestamp()`, unheldAt: obs.providerTime ?? null,
    closedAt: sql`clock_timestamp()`, closeReason: "unheld" }).where(eq(holdSpans.id, open.id)).returning();
  await d.event("hold.ended", { spanId: open.id, cause: open.cause, legId: obs.legId, reason: "unheld", ...heldMs(row) },
    causedBy(scope, obs));
}

/** The call is over: every open span closes with it (a hang-up while held). */
export async function closeSpansAtEnd(d: Decision, scope: Scope): Promise<void> {
  const open = await d.tx.select().from(holdSpans).where(and(eq(holdSpans.interactionId, scope.interactionId), isNull(holdSpans.closedAt))).for("update");
  for (const span of open) {
    const [row] = await d.tx.update(holdSpans).set({ closedAt: sql`clock_timestamp()`, closeReason: "call-ended" }).where(eq(holdSpans.id, span.id)).returning();
    await d.event("hold.ended", { spanId: span.id, cause: span.cause, legId: span.legId, reason: "call-ended", ...heldMs(row) }, scope);
  }
}

/** Held time on the engine's clock, from the applied confirmation; unknown when the hold was never confirmed. */
function heldMs(span: typeof holdSpans.$inferSelect) {
  return { heldMs: span.heldConfirmedAt && span.closedAt ? span.closedAt.getTime() - span.heldConfirmedAt.getTime() : null, heldMsBasis: "engine-applied" };
}
