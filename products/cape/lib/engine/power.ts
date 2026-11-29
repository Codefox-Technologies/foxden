import { and, eq, ne, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { agentSessions } from "@/lib/db/schema/scope";
import { campaigns, powerRuns } from "@/lib/db/schema/campaigns";
import { leadNumbers, leads } from "@/lib/db/schema/lists";
import { outboundAttempts } from "@/lib/db/schema/outbound";
import { newId } from "@/lib/ids";
import { listOffers } from "@/lib/agent/session";
import { readCallingSettings, teamOf } from "@/lib/admin/calling";
import { releaseHold } from "@/lib/campaigns/verdict";
import { claimNextLead, releaseStaleHolds } from "@/lib/lists/preview";
import type { PowerAction, PowerActionRefusal, PowerReason, PowerRefusal, PowerView } from "@/lib/campaigns/power";
import { wrapupSecondsSql } from "./voicemail";
import { consultOnlyLegSql } from "./consult";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { dialLeadIn } from "./leads";
import { dialSwitches, type DialResult } from "./outbound";
import { driverConfig } from "@/lib/driver/config";
import { warmTerminationRate } from "@/lib/outbound/rate-warm";
import { beforeLeadDial } from "@/lib/fennec/lookup";
import { fennecPeer } from "@/lib/fennec/settings";

/**
 * Plan 07 P3 (stage 10): power dialling. A campaign set to `power` lets an agent start a **run**; after each call (a saved
 * wrap-up, or a call nobody answered) the console waits the campaign's gap and asks `nextPowerCall`, and Cape takes her
 * next lead and dials it. The engine decides; the console only times the gap and asks.
 *
 * **One step, one decision** (`nextPowerCall`): under the engine lease, the run row locked and her `lead-hold` lock held,
 * it checks the run is running and hers, her session current and not away, no call or wrap-up of hers open and no
 * inbound offer ringing for her (inbound comes first); lets go of the lead her last call was from (the retry plan its
 * attempt left, exactly as Next lead does); takes her next lead on the run's campaign (`claimNextLead`, Preview's own
 * query); and dials it through `dialLeadIn` — the Preview card's Call, so `dialInDecision` runs unchanged: the lawful-call
 * admission (here, at her join and at the fence), the caps, the ledger. Nothing here dials any other way.
 *
 * **A lead the dial refuses for a reason about the person** (its window, the do-not-call list, its caps, not yet due…)
 * is let go (back as it was, behind the rest) and the next lead is tried, up to `POWER_TRIES` in one step; then the run
 * pauses `no_lead_now`. **Fennec first** (review F4 C1, D24): a lead of a client linked to Fennec is dialled only after
 * Fennec was asked about its numbers in this step, outside the decision — the lead the countdown named before the first
 * decision, and a lead the loop reaches unasked is kept, asked about, and dialled in the next decision (up to
 * `FENNEC_ROUNDS` in one step). A Fennec that did not answer pauses the run `fennec_unreachable`.
 * A refusal that is not about the person pauses the run with its reason: a cap or the
 * client's daily budget, no line or caller ID, an unrated destination, outbound switched off. A call the provider could
 * not place (the last attempt `not-placed` for a reason that is not an admission rule) pauses it `not_placed` at the next
 * step. Unanswered calls in a row are not a reason: that is normal in sales.
 *
 * **Pause** is "stop after this call": the run stays and `next` refuses `not_running`. **Stop** ends it and lets go of a
 * lead she holds (unless a call from it is live: that call's wrap-up and its lapse settle it, as in preview). A run is
 * her session's: a session that ended reads as stopped `session_gone`, and the worker pauses every running run when it
 * starts (`pausePowerRunsAtBoot`) — a run never survives an engine restart running.
 */
export const POWER_TRIES = 20;
/** Review F4 C1: the decisions one step may take, each after asking Fennec about one more lead. */
export const FENNEC_ROUNDS = 3;

type Run = typeof powerRuns.$inferSelect;
export type PowerNextResult = (Extract<DialResult, { status: "dialling" }> & { power: PowerView })
  | { status: "ready"; lead: { id: string; name: string }; power: PowerView }
  | { status: "refused"; reason: PowerRefusal; detail?: string; country?: string; power: PowerView | null };
export type PowerActionResult = { status: "ok"; power: PowerView } | { status: "refused"; reason: PowerActionRefusal; power: PowerView | null };

/** Admission rules about the person (or the lead): the step lets the lead go and tries the next one. */
const PERSON_RULES = new Set(["invalid_number", "country_not_allowed", "own_number", "suppressed", "sales_not_home", "sales_not_za",
  "no_recent_contact", "not_a_customer", "consent_refused", "no_consent", "registry_not_cleared", "outside_callee_hours",
  "lead_closed", "lead_held", "not_yet_eligible", "in_progress", "lifetime_cap", "daily_cap", "rolling_cap", "abandon_lockout"]);
/**
 * Review F4 M2: the windows that are the clock's, the same for every (South African) lead — the line's hours, the SA sales
 * hours and their last minutes, a campaign's hours. The first one pauses the run `outside_hours`; no lead is let go for it.
 */
const CLOCK_RULES = new Set(["outside_window", "outside_sales_hours", "sales_last_minutes", "outside_campaign_hours"]);
/** Review F4 M3: rules about one number of a lead, not the lead — the step tries its other active numbers first. */
const NUMBER_RULES = new Set(["invalid_number", "country_not_allowed", "own_number", "suppressed", "sales_not_home", "sales_not_za", "no_recent_contact", "not_a_customer",
  "consent_refused", "no_consent", "registry_not_cleared", "outside_callee_hours", "fennec_unchecked"]);

/** How a refused dial reads in a power step: try the next lead, or pause the run with a reason (or, transient, neither). */
export function classifyDialRefusal(r: { reason: string; detail?: string }): { next: true } | { next: false; reason: PowerRefusal } {
  switch (r.reason) {
    case "busy": return r.detail === "pending_offline" ? { next: false, reason: "not_available" } : { next: false, reason: "on_call" };
    case "stale_session": return { next: false, reason: "stale_session" };
    case "not_yours": case "list_not_ready": case "number_inactive": case "source_mismatch": case "lead_not_found": return { next: true };
    case "bounds":
      // Review F4 I2: a full slot is a moment's wait (the run keeps running), never a pause.
      if (r.detail === "concurrency" || r.detail === "leg_slots") return { next: false, reason: "slot_full" };
      return r.detail === "budget" ? { next: false, reason: "budget_reached" }
        : r.detail === "rate_unavailable" || r.detail === "unrated_destination" ? { next: false, reason: "not_placed" } : { next: false, reason: "cap_reached" };
    case "admission_refused":
      if (r.detail === "fennec_unchecked") return { next: false, reason: "fennec_unreachable" };
      if (r.detail && CLOCK_RULES.has(r.detail)) return { next: false, reason: "outside_hours" };
      return r.detail && PERSON_RULES.has(r.detail) ? { next: true } : { next: false, reason: "not_placed" };
    default: return { next: false, reason: "not_placed" }; // outbound off, no evidence for outbound on this driver, …
  }
}
/** A refusal that pauses (or stops) the run, and the reason the run then carries. */
const PAUSES: Partial<Record<PowerRefusal, PowerReason>> = { not_available: "not_available", no_lead_now: "no_lead_now", cap_reached: "cap_reached",
  budget_reached: "budget_reached", not_placed: "not_placed", fennec_unreachable: "fennec_unreachable", outside_hours: "outside_hours" };
/** Placements an attempt ends with that are not about the person: the next step pauses `not_placed`. */
const SYSTEM_UNPLACED = new Set(["outbound-off", "agent-not-joined"]);
/** Review F4 I2: a slot taken between her dial and her join is a moment's matter: no pause. */
const SLOT_RULES = new Set(["concurrency", "leg_slots"]);

async function viewOf(tx: Tx, run: Run, sessionGone = false): Promise<PowerView> {
  const [c] = await tx.select({ name: campaigns.name, gap: campaigns.powerGapSeconds }).from(campaigns).where(eq(campaigns.id, run.campaignId));
  const stopped = sessionGone && run.state !== "stopped";
  return { runId: run.id, state: stopped ? "stopped" : run.state as PowerView["state"], campaignId: run.campaignId, campaignName: c?.name ?? "",
    reason: stopped ? "session_gone" : run.reason as PowerReason | null, calls: run.calls, gapSeconds: c?.gap ?? 5 };
}

/** `GET /api/agent/status`'s `power`: her session's run, or her last run if it stopped in the last minute; null if none. */
export async function readPowerView(agentSessionId: string): Promise<PowerView | null> {
  const [run] = await db.select().from(powerRuns).where(and(eq(powerRuns.agentSessionId, agentSessionId),
    sql`(${powerRuns.state} <> 'stopped' OR ${powerRuns.endedAt} > clock_timestamp() - interval '1 minute')`))
    .orderBy(sql`${powerRuns.startedAt} DESC`).limit(1);
  if (!run) return null;
  const [s] = await db.select({ state: agentSessions.state }).from(agentSessions).where(eq(agentSessions.id, agentSessionId));
  return viewOf(db as unknown as Tx, run, s?.state !== "active");
}

/**
 * `GET /api/agent/power`: her current session's run, and the power campaigns she may start one on — active, set to power,
 * of a kind of call her team may make, holding a ready list.
 */
export async function readPowerForUser(userId: string): Promise<{ power: PowerView | null; campaigns: { id: string; name: string; gapSeconds: number }[] }> {
  const [s] = await db.select({ id: agentSessions.id, tenantId: agentSessions.tenantId }).from(agentSessions)
    .where(and(eq(agentSessions.userId, userId), eq(agentSessions.state, "active")));
  if (!s) return { power: null, campaigns: [] };
  const enabled = await enabledPurposes(db as unknown as Tx, s.tenantId, userId);
  const rows = enabled.length ? await db.execute<{ id: string; name: string; gap: number }>(sql`SELECT c.id, c.name, c.power_gap_seconds AS gap FROM campaigns c
    WHERE c.tenant_id = ${s.tenantId} AND c.state = 'active' AND c.dial_mode = 'power' AND c.purpose = ANY(${`{${enabled.join(",")}}`}::text[])
      AND EXISTS (SELECT 1 FROM lists l WHERE l.campaign_id = c.id AND l.state = 'ready') ORDER BY c.name`) : [];
  return { power: await readPowerView(s.id), campaigns: rows.map(r => ({ id: r.id, name: r.name, gapSeconds: Number(r.gap) })) };
}

async function setRun(tx: Tx, run: Run, state: Run["state"], reason: PowerReason | null): Promise<Run> {
  const [next] = await tx.update(powerRuns).set({ state, reason, updatedAt: sql`clock_timestamp()`,
    ...(state === "stopped" ? { endedAt: sql`clock_timestamp()` } : {}) }).where(eq(powerRuns.id, run.id)).returning();
  return next;
}

/** Her session, current: the same test every console decision makes. */
async function currentSession(tx: Tx, args: { userId: string; agentSessionId: string; generation: number }) {
  const [s] = await tx.select().from(agentSessions).where(eq(agentSessions.id, args.agentSessionId)).for("update");
  return s && s.userId === args.userId && s.state === "active" && s.generation === args.generation ? s : null;
}

/** The purposes her team may call (Settings → Calling), as the Preview card reads them. */
async function enabledPurposes(tx: Tx, tenantId: string, userId: string): Promise<string[]> {
  const [u] = await tx.select({ role: users.role, teamLead: users.teamLead }).from(users).where(eq(users.id, userId));
  if (!u) return [];
  const settings = await readCallingSettings(tx, tenantId);
  return [...settings.purposes[teamOf(u)]];
}

/** Start, pause, resume or stop her run. One decision; the run row is the only thing written (and, on Stop, her held lead let go). */
export async function powerAction(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number } & PowerAction):
  Promise<PowerActionResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const session = await currentSession(tx, args);
    if (!session) return { status: "refused", reason: "stale_session", power: null } as const;
    // A run left open on an ended session of hers is stopped now (it would read as stopped already).
    await tx.execute(sql`UPDATE power_runs SET state = 'stopped', reason = 'session_gone', ended_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE user_id = ${args.userId} AND state <> 'stopped' AND agent_session_id <> ${session.id}`);
    const [open] = await tx.select().from(powerRuns).where(and(eq(powerRuns.agentSessionId, session.id), ne(powerRuns.state, "stopped"))).for("update");
    if (args.action === "start") {
      if (open?.state === "running") return { status: "refused", reason: "already_running", power: await viewOf(tx, open) } as const;
      const [c] = await tx.select().from(campaigns).where(and(eq(campaigns.id, args.campaignId), eq(campaigns.tenantId, session.tenantId)));
      if (!c || c.state === "archived") return { status: "refused", reason: "campaign_not_found", power: null } as const;
      if (c.dialMode !== "power") return { status: "refused", reason: "campaign_not_power", power: null } as const;
      if (c.state !== "active") return { status: "refused", reason: "campaign_not_active", power: null } as const;
      if (!(await enabledPurposes(tx, session.tenantId, args.userId)).includes(c.purpose)) return { status: "refused", reason: "purpose_not_enabled", power: null } as const;
      // A paused run on another campaign is replaced: one open run a session.
      if (open) await setRun(tx, open, "stopped", "stopped");
      const [run] = await tx.insert(powerRuns).values({ id: newId("pwr"), tenantId: session.tenantId, userId: args.userId, agentSessionId: session.id,
        campaignId: c.id }).returning();
      await d.event("power.started", { runId: run.id, campaignId: c.id, agentSessionId: session.id, userId: args.userId }, { tenantId: session.tenantId, clientId: c.clientId });
      return { status: "ok", power: await viewOf(tx, run) } as const;
    }
    if (!open) return { status: "refused", reason: "no_run", power: null } as const;
    if (args.action === "resume") {
      const [c] = await tx.select({ dialMode: campaigns.dialMode, state: campaigns.state }).from(campaigns).where(eq(campaigns.id, open.campaignId));
      if (c?.dialMode !== "power") return { status: "refused", reason: "campaign_not_power", power: await viewOf(tx, open) } as const;
      if (c.state !== "active") return { status: "refused", reason: "campaign_not_active", power: await viewOf(tx, open) } as const;
    }
    const run = args.action === "resume" ? await setRun(tx, open, "running", null)
      : args.action === "pause" ? await setRun(tx, open, "paused", "paused") : await setRun(tx, open, "stopped", "stopped");
    if (args.action === "stop") await letGoOfHeldLead(tx, args.userId, session.tenantId, false);
    await d.event(`power.${args.action === "resume" ? "resumed" : args.action === "pause" ? "paused" : "stopped"}`,
      { runId: run.id, campaignId: run.campaignId, agentSessionId: session.id, userId: args.userId, calls: run.calls }, { tenantId: session.tenantId });
    return { status: "ok", power: await viewOf(tx, run) } as const;
  });
}

/**
 * Let go of the lead she holds, unless a call from it is live: called this hold → the plan its last attempt left (Next
 * lead), not called → back as it was. `skip`: put an uncalled one behind the rest (a refused dial in a power step).
 * `keepUncalledOn`: a campaign whose uncalled lead she keeps (the one the countdown named). Returns the lead she still holds
 * uncalled, `live` when a call from it is still live (kept), or null.
 */
async function letGoOfHeldLead(tx: Tx, userId: string, tenantId: string, skip: boolean, leadId?: string, keepUncalledOn?: string): Promise<string | "live" | null> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`lead-hold:${userId}`}))`);
  const [lead] = await tx.select().from(leads).where(and(eq(leads.claimedBy, userId), eq(leads.state, "previewing"), eq(leads.tenantId, tenantId),
    ...(leadId ? [eq(leads.id, leadId)] : []))).for("update");
  if (!lead) return null;
  const [f] = await tx.execute<{ called: boolean; on_call: boolean; campaign_id: string | null }>(sql`SELECT
    (SELECT l.campaign_id FROM lists l WHERE l.id = ${lead.listId}) AS campaign_id,
    EXISTS (SELECT 1 FROM outbound_attempts a WHERE a.source = 'list' AND a.source_ref = ${lead.id} AND a.created_at >= ${lead.claimedAt!.toISOString()}::timestamptz
      AND a.placement IN ('placed', 'unknown')) AS called,
    EXISTS (SELECT 1 FROM outbound_attempts a JOIN interactions i ON i.id = a.interaction_id WHERE a.source = 'list' AND a.source_ref = ${lead.id}
      AND i.state = 'live') AS on_call`);
  if (f.on_call) return "live";
  if (!f.called && keepUncalledOn && f.campaign_id === keepUncalledOn) return lead.id;
  // Preview's own rule (`ruled`): on a campaign's list, or carrying a plan from one.
  if (f.campaign_id !== null || lead.verdict !== null || lead.nextEligibleAt !== null) { await releaseHold(tx, lead, { by: userId, called: f.called, skip }); return null; }
  if (f.called) await tx.update(leads).set({ state: "done", claimedBy: null, claimedAt: null, closedAt: sql`clock_timestamp()`, closedBy: userId, closeReason: "called" })
    .where(eq(leads.id, lead.id));
  else await tx.update(leads).set({ state: "new", claimedBy: null, claimedAt: null, ...(skip ? { skippedAt: sql`clock_timestamp()`, skips: sql`${leads.skips} + 1` } : {}) })
    .where(eq(leads.id, lead.id));
  return null;
}

/** Her open wrap-up: a call of this session she took (not a consult she only advised on), answered, with no wrap-up of hers,
 * inside the tenant's wrap-up window (0080). */
const wrapupOwedSql = (agentSessionId: string) => sql`EXISTS (SELECT 1 FROM legs l JOIN interactions i ON i.id = l.interaction_id
  WHERE l.agent_session_id = ${agentSessionId} AND l.role = 'agent' AND NOT ${consultOnlyLegSql(sql`l.id`)}
    AND (EXISTS (SELECT 1 FROM observations o WHERE o.interaction_id = l.interaction_id AND o.leg_id = l.id AND o.type = 'member.joined' AND o.applied_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM admissions a JOIN operations op ON op.id = a.operation_id
        WHERE a.interaction_id = l.interaction_id AND a.leg_id = l.id AND a.role = 'agent' AND op.state = 'effected'))
    AND (i.direction = 'inbound' OR EXISTS (SELECT 1 FROM outbound_attempts a WHERE a.interaction_id = i.id AND a.answered_at IS NOT NULL
      AND a.result_detail IS DISTINCT FROM 'answered-without-agent'))
    AND COALESCE(l.ended_at, i.closed_at, clock_timestamp()) > clock_timestamp() - ${wrapupSecondsSql(sql`i.tenant_id`)} * interval '1 second'
    AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = l.interaction_id AND e.type = 'wrapup.recorded'
      AND e.payload->>'agentSessionId' = ${agentSessionId}))`;

/**
 * The power step (`POST /api/agent/power/next`): at most one call for her, or a refusal with a reason (see the header).
 * `offers`: whether an inbound offer is ringing for her now — read before the decision (`listOffers`, the console's own
 * read); the dial it allows makes her busy to routing in the same commit (her join token).
 */
export async function nextPowerCall(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; dial?: boolean }): Promise<PowerNextResult> {
  const [s] = await db.select({ tenantId: agentSessions.tenantId }).from(agentSessions).where(eq(agentSessions.id, args.agentSessionId));
  const ringing = s ? (await listOffers(s.tenantId, args.userId)).length > 0 : false;
  const switches = dialSwitches();
  // Review F4 C1: Fennec is asked about the lead the countdown named (every active number) before the decision that dials it;
  // a lead the step reaches unasked comes back as `checking`, is asked about here, and the next decision dials it.
  const asked = new Set<string>();
  const [named] = args.dial === false ? [] : await db.select({ id: leads.id }).from(leads)
    .where(and(eq(leads.claimedBy, args.userId), eq(leads.state, "previewing"))).limit(1);
  if (named) { await beforeLeadDial(named.id, null).catch(() => {}); asked.add(named.id); }
  let step = await decide(owner, d => powerStep(d, args, ringing, switches, asked));
  for (let round = 1; step.status === "checking"; round++) {
    if (round >= FENNEC_ROUNDS) { step = { status: "refused", reason: "checking", power: step.power }; break; }
    await beforeLeadDial(step.leadId, null).catch(() => {});
    asked.add(step.leadId);
    step = await decide(owner, d => powerStep(d, args, ringing, switches, asked));
  }
  const result: PowerNextResult = step;
  // `withDestinationRate`'s job, kept here so the step's answer keeps its `power`: an unrated destination's rate is looked
  // up in the background, never inside the decision, and the run says the call couldn't be placed.
  if (result.status === "refused" && result.detail === "unrated_destination") {
    void warmTerminationRate(driverConfig().id, result.country);
    return { status: "refused", reason: result.reason, detail: "rate_unavailable", power: result.power };
  }
  return result;
}

/** Review F4 C1: whether a lead's client is linked to Fennec (its switch on, this instance paired). */
async function fennecLinked(tx: Tx, clientId: string): Promise<boolean> {
  if (!fennecPeer()) return false;
  const [row] = await tx.execute(sql`SELECT 1 FROM fennec_links WHERE client_id = ${clientId} AND enabled`);
  return !!row;
}

async function powerStep(d: Decision, args: { userId: string; agentSessionId: string; generation: number; dial?: boolean }, ringing: boolean,
  switches: DialResult | null, asked: ReadonlySet<string> = new Set()): Promise<PowerNextResult | { status: "checking"; leadId: string; power: PowerView }> {
  const { tx } = d;
  const [run] = await tx.select().from(powerRuns).where(and(eq(powerRuns.agentSessionId, args.agentSessionId), ne(powerRuns.state, "stopped"))).for("update");
  const session = await currentSession(tx, args);
  if (!session) {
    if (run) await setRun(tx, run, "stopped", "session_gone");
    return { status: "refused", reason: run ? "session_gone" : "stale_session", power: run ? await viewOf(tx, run, true) : null };
  }
  if (!run || run.userId !== args.userId) return { status: "refused", reason: "not_running", power: null };
  if (run.state !== "running") return { status: "refused", reason: "not_running", power: await viewOf(tx, run) };
  const pause = async (reason: PowerRefusal, detail?: string): Promise<PowerNextResult> => {
    const r = await setRun(tx, run, "paused", PAUSES[reason]!);
    await d.event("power.paused", { runId: run.id, campaignId: run.campaignId, agentSessionId: session.id, userId: args.userId, reason, ...(detail ? { detail } : {}),
      calls: r.calls }, { tenantId: session.tenantId });
    return { status: "refused", reason, ...(detail ? { detail } : {}), power: await viewOf(tx, r) };
  };
  const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, run.campaignId));
  if (!c || c.dialMode !== "power" || c.state !== "active") {
    const r = await setRun(tx, run, "paused", "campaign_not_power");
    return { status: "refused", reason: "no_lead_now", detail: c?.state !== "active" ? "campaign_not_active" : "campaign_not_power", power: await viewOf(tx, r) };
  }
  if (session.awayReason || session.pendingOfflineAt) return pause("not_available", session.awayReason ?? "pending_offline");
  // Inbound first: an offer ringing for her refuses the step and leaves the run running (the console shows the offer).
  if (ringing) return { status: "refused", reason: "offer_ringing", power: await viewOf(tx, run) };
  const [busy] = await tx.execute<{ on_call: boolean; owed: boolean }>(sql`SELECT
    (EXISTS (SELECT 1 FROM admissions a JOIN legs l ON l.id = a.leg_id JOIN interactions i ON i.id = a.interaction_id
      WHERE l.agent_session_id = ${session.id} AND a.role = 'agent' AND a.state = 'admitted' AND i.state = 'live' AND l.state <> 'ended')
     OR EXISTS (SELECT 1 FROM join_tokens jt WHERE jt.agent_session_id = ${session.id} AND jt.used_at IS NULL AND jt.expires_at > clock_timestamp())
     OR EXISTS (SELECT 1 FROM outbound_attempts a JOIN interactions i ON i.id = a.interaction_id AND i.state = 'live'
      WHERE a.agent_session_id = ${session.id} AND a.ended_at IS NULL)) AS on_call,
    ${wrapupOwedSql(session.id)} AS owed`);
  if (busy.on_call) return { status: "refused", reason: "on_call", power: await viewOf(tx, run) };
  if (busy.owed) return { status: "refused", reason: "wrapup_owed", power: await viewOf(tx, run) };
  // Her last power call that the provider could not place for a reason not about the person: pause, once.
  if (run.lastAttemptId) {
    const [last] = await tx.select({ placement: outboundAttempts.placement, detail: outboundAttempts.resultDetail }).from(outboundAttempts)
      .where(eq(outboundAttempts.id, run.lastAttemptId));
    // Review F4 M1: an attempt never sent is `never-executed` (`not-placed` is its result). The fence names its rule as
    // `origination_fence_refused:admission:<rule>`: a rule about the person (do not call added late) is not a pause.
    const rule = last?.detail?.replace(/^origination_fence_refused:admission:/, "") ?? null;
    if (last?.placement === "never-executed" && !(rule && SLOT_RULES.has(rule)) && (!rule || SYSTEM_UNPLACED.has(rule) || !PERSON_RULES.has(rule))) {
      await tx.update(powerRuns).set({ lastAttemptId: null }).where(eq(powerRuns.id, run.id));
      return pause(rule && CLOCK_RULES.has(rule) ? "outside_hours" : "not_placed", last.detail ?? undefined);
    }
  }
  if (switches) {
    const k = classifyDialRefusal({ reason: switches.status === "refused" ? switches.reason : "outbound_off", detail: switches.status === "refused" ? switches.detail : undefined });
    return pause(k.next ? "not_placed" : k.reason);
  }
  const enabled = await enabledPurposes(tx, session.tenantId, args.userId);
  if (!enabled.includes(c.purpose)) return pause("no_lead_now", "purpose_not_enabled");
  // The lead her last call was from: let go as Next lead does (the plan its attempt left). An uncalled lead of this
  // campaign she holds — the one the countdown named — is kept, and dialled first.
  const kept = await letGoOfHeldLead(tx, args.userId, session.tenantId, false, undefined, c.id);
  // Her last call's room is still closing (its interaction not yet over): a moment's refusal, as on a call.
  if (kept === "live") return { status: "refused", reason: "on_call", power: await viewOf(tx, run) };
  const held = kept;
  await releaseStaleHolds(tx, session.tenantId);
  if (args.dial === false) {
    // The countdown's start: her next lead, taken and named — dialled when it runs out (or on Call now).
    const leadId = held ?? await claimNextLead(tx, { tenantId: session.tenantId, userId: args.userId, enabled, campaignId: c.id });
    if (!leadId) return pause("no_lead_now", "none_due");
    const [lead] = await tx.select({ id: leads.id, name: leads.name }).from(leads).where(eq(leads.id, leadId));
    return { status: "ready", lead, power: await viewOf(tx, run) };
  }
  // Review F4 M8: an offer that started ringing for her since the step's first read — read again here, in the decision.
  if ((await listOffers(session.tenantId, args.userId)).length > 0) return { status: "refused", reason: "offer_ringing", power: await viewOf(tx, run) };
  const tried: string[] = [];
  for (let i = 0; i < POWER_TRIES; i++) {
    const leadId = i === 0 && held ? held : await claimNextLead(tx, { tenantId: session.tenantId, userId: args.userId, enabled, campaignId: c.id, exclude: tried });
    if (!leadId) break;
    tried.push(leadId);
    const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId));
    // Review F4 C1: not asked about yet — kept (hers, uncalled) and asked about before the next decision dials it.
    if (!asked.has(leadId) && await fennecLinked(tx, lead.clientId)) return { status: "checking", leadId, power: await viewOf(tx, run) };
    const nums = await tx.select().from(leadNumbers).where(and(eq(leadNumbers.leadId, leadId), eq(leadNumbers.active, true))).orderBy(leadNumbers.position);
    const planned = nums.find(n => n.id === lead.nextNumberId) ?? nums[0];
    let result: Awaited<ReturnType<typeof dialLeadIn>> = { status: "refused", reason: "number_inactive" };
    for (const number of planned ? [planned, ...nums.filter(n => n.id !== planned.id)] : []) {
      // Review F4 M6: `noWait` — a number another decision is dialling is refused `in_progress` at once, never waited on.
      result = await dialLeadIn(d, { userId: args.userId, agentSessionId: session.id, generation: session.generation, leadId, numberId: number.id, noWait: true });
      // Review F4 M3: refused for this number alone (do not call on it, its basis …) — the lead's other numbers are tried first.
      if (!(result.status === "refused" && result.reason === "admission_refused" && "detail" in result && result.detail && NUMBER_RULES.has(result.detail))) break;
    }
    if (result.status === "dialling") {
      const [r] = await tx.update(powerRuns).set({ calls: sql`${powerRuns.calls} + 1`, lastAttemptId: result.attemptId, updatedAt: sql`clock_timestamp()` })
        .where(eq(powerRuns.id, run.id)).returning();
      await d.event("power.dialled", { runId: run.id, campaignId: c.id, leadId, attemptId: result.attemptId, tried: tried.length, agentSessionId: session.id,
        userId: args.userId }, { tenantId: session.tenantId, clientId: c.clientId, interactionId: result.interactionId });
      return { ...result, power: await viewOf(tx, r) };
    }
    const k = classifyDialRefusal(result);
    if (!k.next) {
      // Not about the person: the lead goes back as it was, the run pauses (or, on a moment's reason, stays running). A full
      // slot (review F4 I2) keeps her lead: the console asks again in a moment and dials the same one.
      if (k.reason !== "slot_full") await letGoOfHeldLead(tx, args.userId, session.tenantId, false, leadId);
      if (PAUSES[k.reason]) {
        const paused = await pause(k.reason, "detail" in result ? result.detail : undefined);
        return paused.status === "refused" && "country" in result && result.country ? { ...paused, country: result.country } : paused;
      }
      return { status: "refused", reason: k.reason, power: await viewOf(tx, run) };
    }
    // About the person: let it go behind the rest, and try the next.
    await letGoOfHeldLead(tx, args.userId, session.tenantId, true, leadId);
  }
  return pause("no_lead_now", tried.length ? `tried_${tried.length}` : "none_due");
}

/** At the worker's start: no run survives an engine restart running. */
export async function pausePowerRunsAtBoot(owner: EngineLease): Promise<number> {
  return decide(owner, async d => {
    const paused = await d.tx.execute<{ id: string }>(sql`UPDATE power_runs SET state = 'paused', reason = 'engine_restarted', updated_at = clock_timestamp()
      WHERE state = 'running' RETURNING id`);
    return paused.length;
  });
}
