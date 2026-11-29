import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { db, type Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { interactions } from "@/lib/db/schema/engine";
import { callerNumbers } from "@/lib/db/schema/never-stranded";
import { callbacks, outboundAttempts } from "@/lib/db/schema/outbound";
import { agentSessions, numbers } from "@/lib/db/schema/scope";
import { driverConfig } from "@/lib/driver/config";
import { newId } from "@/lib/ids";
import { tenantZone } from "@/lib/reports/reporting-zone";
import { evaluateCalendar, loadCalendar } from "@/lib/routing/calendar";
import { CALLBACK_MAX_DAYS, CALLBACK_MIN_LEAD_SECONDS, calleeZone, type CallbackBooking, type CallbackBookingRefusal } from "@/lib/outbound/callbacks";
import { countryOf } from "@/lib/outbound/number";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { dialInDecision, dialSwitches, salesWindowAt, withDestinationRate, type DialResult } from "./outbound";

/**
 * Callbacks for me or the team (plan 03 P5; SQL 0038 tells a callback's life).
 *
 *  - **Booked at wrap-up** (`checkBooking` + `insertBooking`, inside `wrapUp`'s decision): "Call back later" on an
 *    outbound call, or "Follow up" on an inbound one, with a time in the callee's own zone, for Me or the Team, and
 *    whether the callee asked for that time. The number is the call's other party; the line is the call's; the kind of
 *    call is the call's own (an inbound call's is "Returning a call"). A booking the call could never be made at is
 *    refused before anything is written: a time already past (or under a minute away), more than four weeks out, when
 *    the line is closed, or — for a sales call the callee did not ask to be called at — outside the SA sales hours.
 *  - **Due** (`sweepCallbacks`, in the tick): at `due_at` a pending callback becomes `due`, one decision each.
 *  - **Offered** (`lib/callbacks/query.ts`): a personal callback only to its owner, a team one to everyone; dialling it
 *    (`dialCallback`) is one decision that holds the row — exclusive, like a worklist claim: a second agent is told who
 *    is calling it — and makes the dial pad's own dial (admission included) with `source: 'callback'`. A requested time
 *    is `requested-time` evidence on every admission row (`lib/engine/outbound.ts` `callbackBasis`).
 *  - **Settled**: a call that reached nobody gives it back as `due` (`outbound.ts` `returnDialledCallback`); its
 *    wrap-up closes it ("Mark the callback done", or a new booking on that call) or gives it back.
 *  - **Leads** reassign open ones in bulk, to the team or one agent (`reassignCallbacks`), access-logged.
 */

type Scope = { tenantId: string; clientId: string; interactionId: string };
type Callback = typeof callbacks.$inferSelect;
const scopeOf = (cb: Callback): Scope => ({ tenantId: cb.tenantId, clientId: cb.clientId, interactionId: cb.interactionId });

export type BookingPlan = { e164: string; numberId: string | null; purpose: "reply" | "service" | "sales"; dueAt: Date; zone: string;
  zoneSource: "number" | "line"; owner: "me" | "team"; requested: boolean };

/** The callee of a call, and the zone a time for them is read in: their country's, else the line's calendar zone. */
export async function calleeOf(q: Tx | typeof db, interaction: typeof interactions.$inferSelect):
  Promise<{ e164: string | null; purpose: "reply" | "service" | "sales"; zone: string; zoneSource: "number" | "line" }> {
  let e164: string | null = null, purpose: "reply" | "service" | "sales" = "reply";
  if (interaction.direction === "outbound") {
    const [attempt] = await q.select({ to: outboundAttempts.toE164, purpose: outboundAttempts.purpose }).from(outboundAttempts)
      .where(eq(outboundAttempts.interactionId, interaction.id)).orderBy(outboundAttempts.createdAt).limit(1);
    e164 = attempt?.to ?? null;
    if (attempt && (attempt.purpose === "service" || attempt.purpose === "sales")) purpose = attempt.purpose;
  } else {
    const [caller] = await q.select({ e164: callerNumbers.e164, numberClass: callerNumbers.numberClass }).from(callerNumbers)
      .where(eq(callerNumbers.interactionId, interaction.id));
    e164 = caller?.numberClass === "presented" ? caller.e164 : null;
  }
  const zone = calleeZone(e164 ? countryOf(e164) : null, await tenantZone(interaction.tenantId, q));
  return { e164, purpose, zone: zone.zone, zoneSource: zone.source };
}

/**
 * Whether a booking can be kept, read in the wrap-up's decision before it writes anything (a refusal leaves the
 * wrap-up unrecorded, so the agent fixes the time and saves once).
 */
export async function checkBooking(d: Decision, interaction: typeof interactions.$inferSelect, callbackOutcome: boolean, booking: CallbackBooking):
  Promise<{ plan: BookingPlan } | { refused: CallbackBookingRefusal }> {
  const { tx } = d;
  if (!callbackOutcome) return { refused: "outcome" };
  const callee = await calleeOf(tx, interaction);
  if (!callee.e164) return { refused: "no_number" };
  const dueAt = new Date(booking.dueAt);
  if (Number.isNaN(dueAt.getTime())) return { refused: "past" };
  const [clock] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  const now = new Date(clock.at).getTime();
  if (dueAt.getTime() < now + CALLBACK_MIN_LEAD_SECONDS * 1000) return { refused: "past" };
  if (dueAt.getTime() > now + CALLBACK_MAX_DAYS * 86_400_000) return { refused: "too_far" };
  // The line's own hours apply to every call (admission rule 7), so a booking it could never be made at is refused now.
  const spec = await loadCalendar(tx, interaction.tenantId, dueAt);
  // No hours saved yet is its own reason: "the line is closed then" sent the agent hunting for an open time that no
  // time could be (every booking is refused until an admin saves the week).
  if (!spec) return { refused: "no_line_hours" };
  if (!evaluateCalendar(spec, dueAt).open) return { refused: "line_closed" };
  // A sales call outside the SA hours can be made only in the slot the callee asked for.
  if (callee.purpose === "sales" && !booking.requested && !(await salesWindowAt(tx, interaction.tenantId, dueAt)).open) return { refused: "sales_hours" };
  return { plan: { e164: callee.e164, numberId: interaction.numberId, purpose: callee.purpose, dueAt, zone: callee.zone, zoneSource: callee.zoneSource,
    owner: booking.owner, requested: booking.requested } };
}

/** Write a checked booking. A callback still open from this call is replaced (a corrected wrap-up books again). */
export async function insertBooking(d: Decision, interaction: typeof interactions.$inferSelect, plan: BookingPlan, args: { userId: string; note: string | null }):
  Promise<string> {
  const { tx } = d;
  const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
  const replaced = await tx.update(callbacks).set({ state: "closed", closedAt: sql`clock_timestamp()`, closedBy: args.userId, closeReason: "replaced",
    updatedAt: sql`clock_timestamp()` }).where(and(eq(callbacks.interactionId, interaction.id), inArray(callbacks.state, ["pending", "due"])))
    .returning({ id: callbacks.id });
  for (const r of replaced) await d.event("callback.replaced", { callbackId: r.id, userId: args.userId }, scope);
  const id = newId("cbk");
  await tx.insert(callbacks).values({ id, ...scope, e164: plan.e164, numberId: plan.numberId, purpose: plan.purpose,
    ownerKind: plan.owner === "me" ? "user" : "team", ownerUserId: plan.owner === "me" ? args.userId : null, dueAt: plan.dueAt, zone: plan.zone,
    zoneSource: plan.zoneSource, requested: plan.requested, note: args.note?.trim() ? args.note.trim().slice(0, 500) : null, createdBy: args.userId });
  await d.event("callback.booked", { callbackId: id, dueAt: plan.dueAt.toISOString(), zone: plan.zone, owner: plan.owner === "me" ? { userId: args.userId } : "team",
    requested: plan.requested, purpose: plan.purpose, userId: args.userId, replaced: replaced.map(r => r.id) }, scope);
  return id;
}

/**
 * The wrap-up of a call that dialled a callback settles it: done ("Mark the callback done", or a new callback booked on
 * this call) closes it as called; otherwise it goes back to `due` for whoever may call it. Any agent with a leg on the
 * call may wrap it up, so a callback handed over by a transfer is settled by the agent who finished it.
 */
export async function settleCallbackByWrapUp(d: Decision, args: { outboundInteractionId: string; userId: string; done: boolean; outcome: string }):
  Promise<string | null> {
  const { tx } = d;
  const [cb] = await tx.select().from(callbacks).where(and(eq(callbacks.dialledInteractionId, args.outboundInteractionId), eq(callbacks.state, "dialled")))
    .for("update");
  if (!cb) return null;
  if (args.done) {
    await tx.update(callbacks).set({ state: "closed", closedAt: sql`clock_timestamp()`, closedBy: args.userId, closeReason: "called", takenBy: null, takenAt: null,
      updatedAt: sql`clock_timestamp()` }).where(eq(callbacks.id, cb.id));
    await d.event("callback.closed", { callbackId: cb.id, reason: "called", via: "wrap-up", userId: args.userId, outboundInteractionId: args.outboundInteractionId,
      outcome: args.outcome }, scopeOf(cb));
  } else {
    await tx.update(callbacks).set({ state: "due", takenBy: null, takenAt: null, updatedAt: sql`clock_timestamp()` }).where(eq(callbacks.id, cb.id));
    await d.event("callback.returned", { callbackId: cb.id, via: "wrap-up", userId: args.userId, outboundInteractionId: args.outboundInteractionId,
      outcome: args.outcome }, scopeOf(cb));
  }
  return cb.id;
}

/** The tick's sweep: every pending callback whose time has come becomes `due`, one decision each. */
export async function sweepCallbacks(owner: EngineLease): Promise<void> {
  const due = await db.execute<{ id: string }>(sql`SELECT id FROM callbacks WHERE state = 'pending' AND due_at <= clock_timestamp() ORDER BY due_at, id LIMIT 100`);
  for (const row of due) await tickItem(owner, "callback", row.id, () => decide(owner, d => markDue(d, row.id)));
}
async function markDue(d: Decision, callbackId: string): Promise<void> {
  const [cb] = await d.tx.select().from(callbacks).where(eq(callbacks.id, callbackId)).for("update");
  if (!cb || cb.state !== "pending") return;
  const changed = await d.tx.update(callbacks).set({ state: "due", dueMarkedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` })
    .where(and(eq(callbacks.id, cb.id), eq(callbacks.state, "pending"), sql`${callbacks.dueAt} <= clock_timestamp()`)).returning({ id: callbacks.id });
  if (!changed.length) return;
  await d.event("callback.due", { callbackId: cb.id, dueAt: cb.dueAt.toISOString(), owner: cb.ownerKind === "user" ? { userId: cb.ownerUserId } : "team" }, scopeOf(cb));
}

export type CallbackDialRefusal = "callback_not_found" | "not_yours" | "already_taken" | "not_due" | "closed";
/**
 * **Call now** on a due callback: one decision that holds the callback's row (so two agents never both call a team
 * callback — the second is told who has it), checks it is hers to call — a personal one only by its owner — and makes
 * the dial pad's own dial: the callback's number, from its line when this instance can call from it, as the kind of
 * call it was booked as (`source: 'callback'`, so the admission reads its basis). A refused dial takes nothing. The
 * agent who called it last may call it again once that call is over ("Try again").
 */
export async function dialCallback(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; callbackId: string }):
  Promise<DialResult | { status: "refused"; reason: CallbackDialRefusal; detail?: string }> {
  return dialSwitches() ?? withDestinationRate(() => decide(owner, async d => {
    const { tx } = d;
    const [cb] = await tx.select().from(callbacks).where(eq(callbacks.id, args.callbackId)).for("update");
    const [session] = await tx.select({ tenantId: agentSessions.tenantId }).from(agentSessions).where(eq(agentSessions.id, args.agentSessionId));
    if (!cb || (session && session.tenantId !== cb.tenantId)) return { status: "refused", reason: "callback_not_found" } as const;
    if (cb.state === "closed") return { status: "refused", reason: "closed" } as const;
    if (cb.ownerKind === "user" && cb.ownerUserId !== args.userId) return { status: "refused", reason: "not_yours" } as const;
    if (cb.state === "pending") return { status: "refused", reason: "not_due" } as const;
    if (cb.state === "dialled") {
      const [taker] = cb.takenBy ? await tx.select({ name: users.name }).from(users).where(eq(users.id, cb.takenBy)) : [];
      const [last] = cb.dialledInteractionId ? await tx.select({ state: interactions.state }).from(interactions).where(eq(interactions.id, cb.dialledInteractionId)) : [];
      if (cb.takenBy !== args.userId || last?.state === "live") return { status: "refused", reason: "already_taken", ...(taker?.name ? { detail: taker.name } : {}) } as const;
    }
    const [line] = cb.numberId ? await tx.select({ id: numbers.id }).from(numbers)
      .where(and(eq(numbers.id, cb.numberId), eq(numbers.tenantId, cb.tenantId), eq(numbers.driver, driverConfig().id))) : [];
    const result = await dialInDecision(d, { userId: args.userId, agentSessionId: args.agentSessionId, generation: args.generation, to: cb.e164,
      fromNumberId: line?.id ?? null, purpose: cb.purpose as "reply" | "service" | "sales", source: "callback", sourceRef: cb.id });
    if (result.status !== "dialling") return result;
    await tx.update(callbacks).set({ state: "dialled", takenBy: args.userId, takenAt: sql`clock_timestamp()`, dialledInteractionId: result.interactionId,
      attempts: sql`${callbacks.attempts} + 1`, updatedAt: sql`clock_timestamp()` }).where(eq(callbacks.id, cb.id));
    await d.event("callback.dialled", { callbackId: cb.id, userId: args.userId, outboundInteractionId: result.interactionId, attemptId: result.attemptId,
      attempt: cb.attempts + 1 }, scopeOf(cb));
    return result;
  }));
}

export type CallbackDoneResult = { status: "ok" } | { status: "refused"; reason: "callback_not_found" | "not_yours" | "closed" | "on_call" };
/**
 * **Mark done** without calling (it was dealt with another way): its owner's for a personal callback, anyone's for a
 * team one, and a lead's or admin's for any. Never while its call is live.
 */
export async function closeCallback(owner: EngineLease, args: { userId: string; callbackId: string }): Promise<CallbackDoneResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const [cb] = await tx.select().from(callbacks).where(eq(callbacks.id, args.callbackId)).for("update");
    const [user] = await tx.select({ role: users.role, teamLead: users.teamLead, deactivatedAt: users.deactivatedAt }).from(users).where(eq(users.id, args.userId));
    if (!cb || !user || user.deactivatedAt) return { status: "refused", reason: "callback_not_found" } as const;
    if (cb.state === "closed") return { status: "refused", reason: "closed" } as const;
    const lead = user.role === "admin" || user.teamLead;
    if (cb.ownerKind === "user" && cb.ownerUserId !== args.userId && cb.takenBy !== args.userId && !lead) return { status: "refused", reason: "not_yours" } as const;
    if (cb.state === "dialled" && cb.dialledInteractionId) {
      const [last] = await tx.select({ state: interactions.state }).from(interactions).where(eq(interactions.id, cb.dialledInteractionId));
      if (last?.state === "live") return { status: "refused", reason: "on_call" } as const;
    }
    await tx.update(callbacks).set({ state: "closed", closedAt: sql`clock_timestamp()`, closedBy: args.userId, closeReason: "done", takenBy: null, takenAt: null,
      updatedAt: sql`clock_timestamp()` }).where(eq(callbacks.id, cb.id));
    await d.event("callback.closed", { callbackId: cb.id, reason: "done", via: "mark-done", userId: args.userId }, scopeOf(cb));
    return { status: "ok" } as const;
  });
}

export type ReassignResult = { status: "reassigned"; reassigned: number }
  | { status: "refused"; reason: "not_reassignable"; ids: string[] } | { status: "refused"; reason: "unknown_agent" | "not_lead" };
/**
 * A lead's bulk reassign: open callbacks (pending or due) to the team, or to one active member — all of them or none,
 * in one decision with its access-log row. One being called (or already closed) is not moved: the lead is told which.
 */
export async function reassignCallbacks(owner: EngineLease, args: { byUserId: string; ids: string[]; to: { kind: "team" } | { kind: "user"; userId: string } }
  & RequestMeta): Promise<ReassignResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const [by] = await tx.select({ role: users.role, teamLead: users.teamLead, deactivatedAt: users.deactivatedAt }).from(users).where(eq(users.id, args.byUserId));
    if (!by || by.deactivatedAt || !(by.role === "admin" || by.teamLead)) return { status: "refused", reason: "not_lead" } as const;
    const ids = [...new Set(args.ids)].sort();
    const rows = await tx.select().from(callbacks).where(inArray(callbacks.id, ids)).orderBy(callbacks.id).for("update");
    const movable = rows.filter(r => r.state === "pending" || r.state === "due");
    if (movable.length !== ids.length) {
      const ok = new Set(movable.map(r => r.id));
      return { status: "refused", reason: "not_reassignable", ids: ids.filter(id => !ok.has(id)) } as const;
    }
    if (args.to.kind === "user") {
      const [target] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, args.to.userId), isNull(users.deactivatedAt)));
      if (!target) return { status: "refused", reason: "unknown_agent" } as const;
    }
    const toUser = args.to.kind === "user" ? args.to.userId : null;
    for (const cb of movable) {
      if (cb.ownerKind === (toUser ? "user" : "team") && cb.ownerUserId === toUser) continue;
      await tx.update(callbacks).set({ ownerKind: toUser ? "user" : "team", ownerUserId: toUser, updatedAt: sql`clock_timestamp()` }).where(eq(callbacks.id, cb.id));
      await d.event("callback.reassigned", { callbackId: cb.id, byUserId: args.byUserId, from: cb.ownerKind === "user" ? { userId: cb.ownerUserId } : "team",
        to: toUser ? { userId: toUser } : "team" }, scopeOf(cb));
    }
    await logAccess(tx, { userId: args.byUserId, action: "lead.callback_reassign", subject: `callbacks:${ids.length}`,
      meta: { ip: args.ip, userAgent: args.userAgent }, detail: { ids, to: toUser ? { userId: toUser } : "team" } });
    return { status: "reassigned", reassigned: movable.length } as const;
  });
}
