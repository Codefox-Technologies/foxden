import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { interactions } from "@/lib/db/schema/engine";
import { callbacks, outboundAttempts } from "@/lib/db/schema/outbound";
import { campaigns } from "@/lib/db/schema/campaigns";
import { leadNumbers, leads } from "@/lib/db/schema/lists";
import { tenantZone } from "@/lib/reports/reporting-zone";
import type { Decision } from "@/lib/engine/decide";
import { findOutcome } from "./builtin";
import { outcomeSetAt } from "./outcome-sets";
import { decideRetry, type AttemptStatus, type RetryVerdict } from "./retry";
import { SYSTEM_OUTCOMES, type NumberKind, type SystemOutcome } from "./types";

/**
 * Plan 03 P7: a campaign call's attempt has ended — when is its lead called again? Decided by the retry engine
 * (`lib/campaigns/retry.ts`) in the decision that ended it, and written on the lead:
 *  - from `lib/engine/outbound.ts` `recordOutcome`, whenever the call's system outcome is recorded or amended (its final
 *    status, a dial never placed, a room that ended before the answer — and the reconciler's late word on an unknown one);
 *  - from the wrap-up (`lib/engine/agent.ts` `wrapUp`), with the agent's outcome and its flags — and again on a correction.
 *
 * What the attempt ended as: never-executed (nothing changes); no final status on a call that is over (an unknown
 * placement, CB-24: held for a person); answered with no wrap-up yet (held until it comes); answered with nobody there
 * (`agent-lost`); the agent's disposition; or the system result.
 *
 * Only the lead's latest counted attempt plans it; a later word about an older one may only close it for an opt-out or a
 * terminal outcome. A closed lead is never reopened. While an agent still holds the lead (`previewing`) the plan waits on
 * the lead and is applied when she lets it go (`releaseHold`): Try again is then refused by the admission until the plan
 * allows it.
 */
export async function planLeadAfterAttempt(d: Decision, attemptId: string): Promise<void> {
  const { tx } = d;
  const [a] = await tx.select().from(outboundAttempts).where(eq(outboundAttempts.id, attemptId));
  if (!a?.campaignId || a.source !== "list" || !a.sourceRef) return;
  const [lead] = await tx.select().from(leads).where(eq(leads.id, a.sourceRef)).for("update");
  const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, a.campaignId));
  if (!lead || !c || lead.state === "done") return;
  const [call] = await tx.select({ state: interactions.state, closedAt: interactions.closedAt }).from(interactions).where(eq(interactions.id, a.interactionId));
  const status = await statusOf(tx, a, call?.state === "closed");
  if (!status) return;
  const [newer] = await tx.execute(sql`SELECT 1 FROM outbound_attempts WHERE source = 'list' AND source_ref = ${lead.id} AND id <> ${a.id}
    AND placement <> 'never-executed' AND created_at > ${a.createdAt.toISOString()}::timestamptz LIMIT 1`);
  const prior = await tx.execute<{ status: string; kind: NumberKind | null }>(sql`SELECT COALESCE(a.disposition, CASE WHEN a.result = 'answered' AND
      a.result_detail = 'answered-without-agent' THEN 'agent-lost' ELSE a.result END, 'unresolved') AS status, n.kind
    FROM outbound_attempts a LEFT JOIN lead_numbers n ON n.lead_id = a.source_ref AND n.e164 = a.to_e164
    WHERE a.source = 'list' AND a.source_ref = ${lead.id} AND a.id <> ${a.id} AND a.placement <> 'never-executed'
      AND a.created_at < ${a.createdAt.toISOString()}::timestamptz`);
  const person = await tx.execute<{ created_at: Date }>(sql`SELECT a.created_at FROM outbound_attempts a WHERE a.client_id = ${a.clientId}
    AND a.placement <> 'never-executed' AND (a.to_e164 IN (SELECT e164 FROM lead_numbers WHERE lead_id = ${lead.id}) OR (a.source = 'list' AND a.source_ref = ${lead.id}))`);
  const numbers = await tx.select().from(leadNumbers).where(eq(leadNumbers.leadId, lead.id)).orderBy(asc(leadNumbers.position));
  const dialled = numbers.find(n => n.e164 === a.toE164);
  const [clock] = await tx.execute<{ now: Date }>(sql`SELECT clock_timestamp() AS now`);
  const verdict = decideRetry({ rules: c.retryRules, caps: { lifetime: c.capLifetime, daily: c.capDaily, rolling24h: c.capRolling24h },
    zone: dialled?.zone ?? await tenantZone(c.tenantId, tx), endedAt: a.endedAt ?? call?.closedAt ?? new Date(clock.now), numberId: dialled?.id ?? "",
    status, prior: prior.map(p => ({ status: p.status, numberKind: p.kind ?? "unknown" })), personDials: person.map(p => new Date(p.created_at)),
    numbers: numbers.map(n => ({ id: n.id, position: n.position, active: n.active, kind: n.kind as NumberKind })) });
  if (verdict.kind === "unchanged") return;
  // A later word about an older attempt only ever closes the lead for an opt-out or a terminal outcome.
  if (newer && !(verdict.kind === "close" && (verdict.reason === "opted-out" || verdict.reason === "terminal"))) return;
  await applyVerdict(d, lead, a, verdict);
}

/** What an attempt ended as, for the retry engine — or null while it hasn't ended. */
async function statusOf(tx: Tx, a: typeof outboundAttempts.$inferSelect, callOver: boolean): Promise<AttemptStatus | null> {
  if (a.placement === "never-executed" || a.result === "not-placed") return { kind: "never-executed" };
  if (a.disposition) {
    const set = await outcomeSetAt(tx, a.outcomeSetId, a.outcomeSetVersion);
    const found = set ? findOutcome(set.definition, a.disposition) : null;
    if (found) {
      const [booked] = found.def.flags.callback ? await tx.select({ id: callbacks.id }).from(callbacks)
        .where(and(eq(callbacks.interactionId, a.interactionId), inArray(callbacks.state, ["pending", "due"]))).limit(1) : [];
      return { kind: "agent", code: a.disposition, flags: found.def.flags, callbackBooked: !!booked };
    }
  }
  if (a.result === "answered") return a.resultDetail === "answered-without-agent" ? { kind: "system", code: "agent-lost" } : { kind: "awaiting-disposition" };
  if (a.result && (SYSTEM_OUTCOMES as readonly string[]).includes(a.result)) return { kind: "system", code: a.result as SystemOutcome };
  return callOver ? { kind: "unresolved" } : null;
}

async function applyVerdict(d: Decision, lead: typeof leads.$inferSelect, a: typeof outboundAttempts.$inferSelect, v: Exclude<RetryVerdict, { kind: "unchanged" }>): Promise<void> {
  const { tx } = d;
  const scope = { tenantId: a.tenantId, clientId: a.clientId, interactionId: a.interactionId };
  if ((v.kind === "retry" || v.kind === "close") && v.retire) {
    const [retired] = await tx.update(leadNumbers).set({ active: false, inactiveReason: "invalid_number" })
      .where(and(eq(leadNumbers.id, v.retire), eq(leadNumbers.active, true))).returning({ id: leadNumbers.id, e164: leadNumbers.e164 });
    if (retired) await d.event("lead.number_retired", { leadId: lead.id, numberId: retired.id, e164: retired.e164, attemptId: a.id, reason: "invalid-number" }, scope);
  }
  const held = lead.state === "previewing";
  const base = { verdictAttemptId: a.id, verdictAt: sql`clock_timestamp()` };
  if (v.kind === "retry") {
    await tx.update(leads).set({ ...base, verdict: "retry", verdictReason: null, nextEligibleAt: v.at, nextNumberId: v.numberId, ...(held ? {} : { state: "resting" }) })
      .where(eq(leads.id, lead.id));
    await d.event("lead.retry_planned", { leadId: lead.id, attemptId: a.id, campaignId: a.campaignId, at: v.at.toISOString(), numberId: v.numberId, rule: v.rule,
      matched: v.matched, why: v.why }, scope);
  } else if (v.kind === "close") {
    await tx.update(leads).set({ ...base, verdict: "close", verdictReason: v.reason,
      ...(held ? {} : { state: "done", closedAt: sql`clock_timestamp()`, closeReason: v.reason, claimedBy: null, claimedAt: null }) }).where(eq(leads.id, lead.id));
    await d.event("lead.closed_by_rules", { leadId: lead.id, attemptId: a.id, campaignId: a.campaignId, reason: v.reason }, scope);
  } else {
    await tx.update(leads).set({ ...base, verdict: "held", verdictReason: v.reason, ...(held ? {} : { state: "blocked" }) }).where(eq(leads.id, lead.id));
    await d.event("lead.held", { leadId: lead.id, attemptId: a.id, campaignId: a.campaignId, reason: v.reason }, scope);
  }
}

/**
 * Plan 03 P7: an agent lets go of a campaign lead she held (Skip / Next lead, or her hold lapsed). With no call placed from
 * this hold it goes back as it was — resting if it had rested before, else new. After one, it takes the plan its last
 * attempt left: resting until the retry time, closed, or held for a person (also when no plan is there yet: never a
 * lead called again on a guess).
 */
export async function releaseHold(tx: Tx, lead: typeof leads.$inferSelect, o: { by: string | null; called: boolean; skip: boolean }): Promise<"new" | "resting" | "blocked" | "done"> {
  const free = { claimedBy: null, claimedAt: null };
  const by = o.by;
  if (!o.called) {
    const state = lead.nextEligibleAt && lead.verdict === "retry" ? "resting" : "new";
    await tx.update(leads).set({ ...free, state, ...(o.skip ? { skippedAt: sql`clock_timestamp()`, skips: sql`${leads.skips} + 1` } : {}) }).where(eq(leads.id, lead.id));
    return state;
  }
  const [latest] = await tx.execute<{ id: string }>(sql`SELECT id FROM outbound_attempts WHERE source = 'list' AND source_ref = ${lead.id}
    AND placement <> 'never-executed' ORDER BY created_at DESC LIMIT 1`);
  const planned = latest && lead.verdictAttemptId === latest.id ? lead.verdict : null;
  if (planned === "retry" && lead.nextEligibleAt) { await tx.update(leads).set({ ...free, state: "resting" }).where(eq(leads.id, lead.id)); return "resting"; }
  if (planned === "close" && lead.verdictReason) {
    await tx.update(leads).set({ ...free, state: "done", closedAt: sql`clock_timestamp()`, closedBy: by, closeReason: lead.verdictReason }).where(eq(leads.id, lead.id));
    return "done";
  }
  await tx.update(leads).set({ ...free, state: "blocked", ...(planned === "held" ? {} : { verdict: "held", verdictReason: "unresolved", verdictAttemptId: latest?.id ?? null,
    verdictAt: sql`clock_timestamp()` }) }).where(eq(leads.id, lead.id));
  return "blocked";
}
