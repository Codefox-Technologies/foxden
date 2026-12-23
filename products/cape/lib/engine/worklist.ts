import { and, eq, sql } from "drizzle-orm";
import { callerNumbers, worklistItems } from "@/lib/db/schema/never-stranded";
import { users } from "@/lib/db/schema/auth";
import { agentSessions, numbers } from "@/lib/db/schema/scope";
import { driverConfig } from "@/lib/driver/config";
import { newId } from "@/lib/ids";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { dialInDecision, dialSwitches, withDestinationRate, type DialResult } from "./outbound";

/** Claiming is exclusive: the row lock and the state predicate mean two agents never return the same call. */
export type WorklistReason = "closed-hours" | "no-agents" | "timed-out" | "outage" | "abandoned" | "menu";
type Scope = { tenantId: string; clientId: string; interactionId: string };

export async function upsertWorklistItem(d: Decision, scope: Scope,
  item: { kind: "voicemail" | "missed"; reason: WorklistReason; segmentId: string | null; numberId: string | null }): Promise<void> {
  const { tx } = d;
  const [existing] = await tx.select().from(worklistItems).where(eq(worklistItems.interactionId, scope.interactionId)).for("update");
  if (!existing) {
    const id = newId("wli");
    await tx.insert(worklistItems).values({ id, ...scope, ...item });
    await d.event("worklist.item_created", { itemId: id, ...item }, scope);
    return;
  }
  // A finished item is not reopened, but it still carries audio that arrived late: the segment on the item is what lets
  // any member play it.
  if (existing.kind === item.kind && existing.reason === item.reason && existing.segmentId === item.segmentId) return;
  await tx.update(worklistItems).set({ kind: item.kind, reason: item.reason, segmentId: item.segmentId, numberId: existing.numberId ?? item.numberId,
    updatedAt: sql`clock_timestamp()` }).where(eq(worklistItems.id, existing.id));
  await d.event("worklist.item_amended", { itemId: existing.id, from: { kind: existing.kind, reason: existing.reason }, to: item }, scope);
}

export type WorklistAction = "claim" | "release" | "done";
export type WorklistResult =
  | { status: "ok" }
  | { status: "refused"; code: "not_found" | "already_claimed" | "not_yours"; claimedBy?: { userId: string; name: string } | null };

export async function changeWorklistItem(owner: EngineLease, args: { userId: string; itemId: string; action: WorklistAction; note?: string | null }): Promise<WorklistResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, args.userId));
    const [item] = await tx.select().from(worklistItems).where(eq(worklistItems.id, args.itemId)).for("update");
    if (!item || !user) return { status: "refused", code: "not_found" } as const;
    const scope = { tenantId: item.tenantId, clientId: item.clientId, interactionId: item.interactionId };
    const holder = async () => {
      if (!item.claimedBy) return null;
      const [u] = await tx.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, item.claimedBy));
      return u ? { userId: u.id, name: u.name } : null;
    };
    if (args.action === "claim") {
      if (item.state === "claimed" && item.claimedBy === args.userId) return { status: "ok" } as const;
      if (item.state !== "open") return { status: "refused", code: "already_claimed", claimedBy: await holder() } as const;
      const changed = await tx.update(worklistItems).set({ state: "claimed", claimedBy: args.userId, claimedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` })
        .where(and(eq(worklistItems.id, item.id), eq(worklistItems.state, "open"))).returning({ id: worklistItems.id });
      if (!changed.length) return { status: "refused", code: "already_claimed", claimedBy: await holder() } as const;
      await d.event("worklist.claimed", { itemId: item.id, userId: args.userId }, scope);
      return { status: "ok" } as const;
    }
    if (item.state !== "claimed" || item.claimedBy !== args.userId) return { status: "refused", code: "not_yours", claimedBy: await holder() } as const;
    if (args.action === "release") {
      await tx.update(worklistItems).set({ state: "open", claimedBy: null, claimedAt: null, updatedAt: sql`clock_timestamp()` }).where(eq(worklistItems.id, item.id));
      await d.event("worklist.released", { itemId: item.id, userId: args.userId }, scope);
      return { status: "ok" } as const;
    }
    const note = args.note?.trim() ? args.note.trim().slice(0, 500) : null;
    await tx.update(worklistItems).set({ state: "done", doneBy: args.userId, doneAt: sql`clock_timestamp()`, doneNote: note, updatedAt: sql`clock_timestamp()` })
      .where(eq(worklistItems.id, item.id));
    await d.event("worklist.done", { itemId: item.id, userId: args.userId, note }, scope);
    return { status: "ok" } as const;
  });
}

/** A refused dial claims nothing. The item is done only when that call's wrap-up says so, or by hand. */
export async function callBack(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; itemId: string;
  fromNumberId?: string | null }): Promise<DialResult> {
  return dialSwitches() ?? withDestinationRate(() => decide(owner, async d => {
    const { tx } = d;
    const [item] = await tx.select().from(worklistItems).where(eq(worklistItems.id, args.itemId)).for("update");
    const [session] = await tx.select({ tenantId: agentSessions.tenantId }).from(agentSessions).where(eq(agentSessions.id, args.agentSessionId));
    if (!item || (session && session.tenantId !== item.tenantId)) return { status: "refused", reason: "item_not_found" } as const;
    if (item.state === "done") return { status: "refused", reason: "item_done" } as const;
    if (item.state === "claimed" && item.claimedBy !== args.userId) {
      const [holder] = item.claimedBy ? await tx.select({ name: users.name }).from(users).where(eq(users.id, item.claimedBy)) : [];
      return { status: "refused", reason: "already_claimed", ...(holder?.name ? { detail: holder.name } : {}) } as const;
    }
    const [caller] = await tx.select().from(callerNumbers).where(eq(callerNumbers.interactionId, item.interactionId));
    if (!caller?.e164 || caller.numberClass !== "presented") return { status: "refused", reason: "withheld", detail: caller?.numberClass ?? "unknown" } as const;
    // The line they called, when this instance can call from it; otherwise the dial chooses by their number (`dialLine`).
    const [theirs] = !args.fromNumberId && item.numberId ? await tx.select({ id: numbers.id }).from(numbers)
      .where(and(eq(numbers.id, item.numberId), eq(numbers.tenantId, item.tenantId), eq(numbers.driver, driverConfig().id))) : [];
    const result = await dialInDecision(d, { userId: args.userId, agentSessionId: args.agentSessionId, generation: args.generation, to: caller.e164,
      fromNumberId: args.fromNumberId ?? theirs?.id ?? null, purpose: "reply", source: "worklist", sourceRef: item.id });
    if (result.status !== "dialling") return result;
    const scope = { tenantId: item.tenantId, clientId: item.clientId, interactionId: item.interactionId };
    await tx.update(worklistItems).set({ state: "claimed", claimedBy: args.userId, ...(item.state === "open" ? { claimedAt: sql`clock_timestamp()` } : {}),
      calledBackInteractionId: result.interactionId, updatedAt: sql`clock_timestamp()` }).where(eq(worklistItems.id, item.id));
    if (item.state === "open") await d.event("worklist.claimed", { itemId: item.id, userId: args.userId, by: "call-back" }, scope);
    await d.event("worklist.called_back", { itemId: item.id, userId: args.userId, outboundInteractionId: result.interactionId, attemptId: result.attemptId }, scope);
    return result;
  }));
}

export async function doneByWrapUp(d: Decision, args: { outboundInteractionId: string; userId: string; note: string | null; outcome: string }): Promise<string | null> {
  const { tx } = d;
  const [item] = await tx.select().from(worklistItems).where(and(eq(worklistItems.calledBackInteractionId, args.outboundInteractionId),
    eq(worklistItems.state, "claimed"), eq(worklistItems.claimedBy, args.userId))).for("update");
  if (!item) return null;
  const note = args.note?.trim() ? args.note.trim().slice(0, 500) : null;
  await tx.update(worklistItems).set({ state: "done", doneBy: args.userId, doneAt: sql`clock_timestamp()`, doneNote: note, updatedAt: sql`clock_timestamp()` })
    .where(eq(worklistItems.id, item.id));
  await d.event("worklist.done", { itemId: item.id, userId: args.userId, hasNote: note !== null, via: "wrap-up", outboundInteractionId: args.outboundInteractionId, outcome: args.outcome },
    { tenantId: item.tenantId, clientId: item.clientId, interactionId: item.interactionId });
  return item.id;
}
