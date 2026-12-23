import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type DbOrTx, type Tx } from "@/lib/db/client";
import { admissions, interactions, joinTokens, legs, mediaSessions, resources } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { callAdmissions, callbacks, outboundAttempts } from "@/lib/db/schema/outbound";
import { agentSessions, numbers } from "@/lib/db/schema/scope";
import { callerNumbers, worklistItems } from "@/lib/db/schema/never-stranded";
import { newId } from "@/lib/ids";
import { mintJoinToken } from "@/lib/tokens/join";
import { getDriver } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";
import { evaluateCalendar, loadCalendar } from "@/lib/routing/calendar";
import { acceptOnEvidence, evidenceEntry } from "@/lib/executor/evidence";
import { admitCall, REPLY_CONTACT_DAYS, SERVICE_CONTACT_DAYS, type AdmissionEvidence, type AdmissionFacts, type AdmissionInput, type AdmissionVerdict,
  type Purpose } from "@/lib/outbound/admission";
import { countryOf, normaliseDialled } from "@/lib/outbound/number";
import { chooseLine, type LineReason } from "@/lib/outbound/line-choice";
import { calleeZones, salesHolidayDates, salesWindow, SA_SALES_PROFILE, type SalesWindowVerdict } from "@/lib/outbound/window";
import { readCallingSettings, teamOf } from "@/lib/admin/calling";
import { users } from "@/lib/db/schema/auth";
import { outboundResult } from "@/lib/outbound/status";
import { unansweredOutbound } from "@/lib/outbound/outcomes";
import { REQUESTED_SLOT_AFTER_MINUTES, REQUESTED_SLOT_BEFORE_MINUTES } from "@/lib/outbound/callbacks";
import { originOf, prefixRate, priceTerms, ratesFor, terminationRated, unratedIsBounded, type Origin, type Quote } from "@/lib/outbound/billing";
import { warmTerminationRate } from "@/lib/outbound/rate-warm";
import { attachCommand, headroom, heldRefs, holdReservations, releaseByProof, type Refusal } from "@/lib/executor/reservations";
import { listBasis, listSource } from "@/lib/lists/source";
import { campaigns, outcomeSets } from "@/lib/db/schema/campaigns";
import { leads } from "@/lib/db/schema/lists";
import { campaignFacts, IN_PROGRESS_SLACK_SECONDS } from "@/lib/campaigns/facts";
import { attemptMayBeLiveSql } from "@/lib/outbound/sql";
import { planLeadAfterAttempt } from "@/lib/campaigns/verdict";
import { fennecPeer } from "@/lib/fennec/settings";
import { effectiveLimits, LEGACY_MAX_CALL_SECONDS } from "@/lib/outbound/limits";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { onCallSql } from "./agent-status";
import { liveExternalLegsSql, liveOutboundSql, releaseExternalLeg } from "./external-transfer";
import { queueTermination, retireExpiredTerminations, terminateWithdrawnAgentLegs } from "./reattach";
import { onInteractionClosed } from "./lifecycle";
import { planRecording } from "./recording";
import { recordCallerNumber } from "./voicemail";

/**
 * The agent joins first, then the customer is dialled into her room, so no answered call finds nobody. The
 * lawful-call admission runs three times: at the dial, when the agent is confirmed in the room, and under lock at the
 * fence. The customer's ONE `participant.originate` is sent once and never repeated on an unknown outcome: a 4xx is
 * never-executed and not counted, a lost answer is `unknown`, counted, and settled only by reads. An answer is the
 * call-status `answered`, never the conference join. As callbacks can be lost, a customer confirmed in the room for
 * `ANSWER_BY_JOIN_SECONDS` counts as answered, or, on a driver that bridges the ringing leg
 * (`outboundJoinsWhileRinging`), one still there past the ring timeout. On the answer the room is promoted to
 * `main-customer` and recording starts, so ringing is never recorded.
 */
export const OUTBOUND_RING_SECONDS = 25;
/** No call is placed for an agent not confirmed in their room this long after the dial. */
const AGENT_JOIN_LIMIT_SECONDS = 10;
const RING_CLEANUP_SLACK_SECONDS = 15;
/** No dispatch after this: an origination not sent by then is no longer wanted (the agent is waiting). */
const OUTBOUND_DISPATCH_SECONDS = 10;
const OUTBOUND_EFFECT_SECONDS = 90;
const ANSWER_BY_JOIN_SECONDS = 5;
/**
 * Where the customer joins while their phone rings, the provider drops an unanswered leg at the ring timeout, so one
 * still in the room this long after it was answered. Must stay under `RING_CLEANUP_SLACK_SECONDS`, or a live call
 * whose `answered` was lost is cleaned up as unanswered.
 */
const ANSWER_BY_STAY_SLACK_SECONDS = 6;
/**
 * The longest any charge of one outbound call can run: the agent's join limit, the dispatch, the ring, the call's own
 * time limit and the clean-up slack. A bound, not an estimate.
 */
export const outboundExposureSeconds = (ringSeconds: number, maxSeconds: number) =>
  AGENT_JOIN_LIMIT_SECONDS + OUTBOUND_DISPATCH_SECONDS + ringSeconds + maxSeconds + RING_CLEANUP_SLACK_SECONDS;

/**
 * The bounded maximum of one outbound call: the customer's leg, its recording, and the agent's browser leg and seat.
 * Given `numbers`, the termination is that number's own price where the price list has one, not the dearest rate of
 * its country.
 */
export async function outboundQuote(tx: DbOrTx, to: { country: string | null; kind: "mobile" | "landline" | "other" | "unknown" }, origin: Origin,
  ringSeconds: number, maxSeconds: number, numbers?: { to: string; from: string | null }): Promise<Quote> {
  const s = outboundExposureSeconds(ringSeconds, maxSeconds);
  return priceTerms([{ charge: "termination", count: 1, seconds: s }, { charge: "platform", count: 1, seconds: s }, { charge: "conference", count: 2, seconds: s },
    { charge: "recording", count: 1, seconds: s }, { charge: "browser", count: 1, seconds: s }],
    await ratesFor(tx, driverConfig().id, to.country, to.kind, origin, numbers), { ...to, origin });
}
/**
 * The day's budget, or a leg slot. A call that sets aside more than the whole cap by itself is never "not enough is
 * left": `budget_unpriced` when the number has no price, else `budget_over_cap`.
 */
const boundsRefusal = (r: Refusal, spend?: Quote) => ({ status: "refused" as const, reason: "bounds" as const,
  detail: r.class !== "spend" ? "leg_slots" : r.amount <= r.cap + 1e-9 ? "budget"
    : spend?.lines.some(l => l.source === "unrated-bound") ? "budget_unpriced" : "budget_over_cap" });

let outbound: { on: boolean; selfDialE164: string | null; ownB2bSales: boolean; assumeDriver: boolean } = { on: false, selfDialE164: null, ownB2bSales: false,
  assumeDriver: false };
/**
 * `CAPE_OUTBOUND` unset = refused. `CAPE_OWN_B2B_SALES` unset = the own-sales setting is never honoured, whatever its
 * rows say.
 */
export function configureOutbound(next: { on: boolean; selfDialE164: string | null; ownB2bSales?: boolean; assumeDriver?: boolean }) {
  outbound = { ...next, ownB2bSales: next.ownB2bSales ?? false, assumeDriver: next.assumeDriver ?? false };
}
/**
 * The self-dial test seam is refused in production: the worker will not start with it. Checked here rather than in
 * the shared env schema, because the test web tier runs `next start` as production on purpose.
 */
export function outboundSwitches(e: { CAPE_OUTBOUND?: "on" | "1"; CAPE_TEST_ONLY_SELF_DIAL_E164?: string; CAPE_OWN_B2B_SALES?: "allowed";
  CAPE_TEST_ONLY_ASSUME_OUTBOUND?: "1" }, nodeEnv: string | undefined) {
  if (e.CAPE_TEST_ONLY_SELF_DIAL_E164 && nodeEnv === "production") throw new Error("CAPE_TEST_ONLY_SELF_DIAL_E164 is a test seam: never in production");
  if (e.CAPE_TEST_ONLY_ASSUME_OUTBOUND && nodeEnv === "production") throw new Error("CAPE_TEST_ONLY_ASSUME_OUTBOUND is a test seam: never in production");
  return { on: e.CAPE_OUTBOUND === "on" || e.CAPE_OUTBOUND === "1", selfDialE164: e.CAPE_TEST_ONLY_SELF_DIAL_E164 ?? null, ownB2bSales: e.CAPE_OWN_B2B_SALES === "allowed",
    assumeDriver: e.CAPE_TEST_ONLY_ASSUME_OUTBOUND === "1" };
}
export function placesOutbound(): boolean { return getDriver().placesOutboundCalls || outbound.assumeDriver; }
/** "unset = refused" holds at every step that could place a call: the dial, the agent's join and the fence. */
export function outboundEnabled(): boolean { return outbound.on; }
export function outboundServerStatus(): { on: boolean; placesOutbound: boolean; ownB2bSales: boolean } {
  return { on: outbound.on, placesOutbound: placesOutbound(), ownB2bSales: outbound.ownB2bSales };
}
export function outboundSelfDial(): string | null { return outbound.selfDialE164; }

type Scope = { tenantId: string; clientId: string; interactionId: string };
type Attempt = typeof outboundAttempts.$inferSelect;

let salesClock: ((at: Date) => Date) | null = null;
/**
 * TEST-ONLY: read the SA sales window at a chosen instant. Every other rule keeps the real clock. Refused outright in
 * production.
 */
export function testOnlySalesClock(next: ((at: Date) => Date) | null) {
  if (next && process.env.NODE_ENV === "production") throw new Error("testOnlySalesClock is a test seam: never in production");
  salesClock = next;
}

/** The facts the admission decides on, read in the caller's transaction (`lib/outbound/admission.ts` says what each rule is). */
export async function admissionFacts(tx: Tx, input: { tenantId: string; clientId: string; to: string | null; fromNumberId: string | null;
  campaignId?: string | null; exceptAttemptId: string | null; evidence?: AdmissionEvidence | null;
  campaign?: { campaignId: string; leadId: string } | null;
  leadId?: string | null }
  /** The dialler's console session, or, for the Preview card's read, which places nothing, the user. */
  & ({ agentSessionId: string } | { userId: string })): Promise<{ at: Date; facts: AdmissionFacts }> {
  const [clock] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  const at = new Date(clock.at);
  // A consent request is enabled for nobody.
  const settings = await readCallingSettings(tx, input.tenantId);
  const [dialler] = "agentSessionId" in input
    ? await tx.select({ role: users.role, teamLead: users.teamLead }).from(agentSessions).innerJoin(users, eq(users.id, agentSessions.userId))
      .where(eq(agentSessions.id, input.agentSessionId))
    : await tx.select({ role: users.role, teamLead: users.teamLead }).from(users).where(eq(users.id, input.userId));
  const team = dialler ? teamOf(dialler) : null;
  const sales = await salesFacts(tx, input, at);
  const own = await tx.select({ e164: numbers.e164 }).from(numbers);
  const [line] = input.fromNumberId ? await tx.select({ id: numbers.id, clientId: numbers.clientId, driver: numbers.driver }).from(numbers)
    .where(eq(numbers.id, input.fromNumberId)).for("share") : [];
  const matched = input.to ? await tx.execute<{ id: string; version: number; scope: string }>(sql`SELECT id, version::float8 AS version, scope
    FROM suppression_entries WHERE tenant_id = ${input.tenantId} AND e164 = ${input.to} AND removed_at IS NULL
      AND effective_at <= clock_timestamp() AND (expires_at IS NULL OR expires_at > clock_timestamp())
      AND (scope = 'tenant' OR (scope = 'client' AND scope_id = ${input.clientId})
        OR (scope = 'campaign' AND scope_id = ${input.campaignId ?? input.campaign?.campaignId ?? null}))
    ORDER BY version`) : [];
  const [version] = await tx.execute<{ v: number }>(sql`SELECT COALESCE(max(version), 0)::float8 AS v FROM suppression_entries WHERE tenant_id = ${input.tenantId}`);
  // When Fennec last answered about this number. Read under the dial's lock, like the do-not-call entries the answer
  // imports.
  const [fennec] = fennecPeer() ? await tx.execute<{ answered_at: Date | null }>(sql`SELECT (SELECT m.fetched_at FROM contact_matches m
      WHERE m.client_id = ${input.clientId} AND m.e164 = ${input.to}) AS answered_at
    FROM fennec_links f WHERE f.client_id = ${input.clientId} AND f.enabled`) : [];
  const spec = await loadCalendar(tx, input.tenantId, at);
  const [bounds] = await tx.execute<{ live: number; external: number; recent: number }>(sql`SELECT ${liveOutboundSql(input.clientId, input.exceptAttemptId)} AS live,
    ${liveExternalLegsSql(input.clientId)} AS external,
    (SELECT count(*)::int FROM outbound_attempts a WHERE a.client_id = ${input.clientId} AND a.id IS DISTINCT FROM ${input.exceptAttemptId}
      AND a.placement <> 'never-executed' AND a.created_at > clock_timestamp() - interval '24 hours') AS recent`);
  // This client's calls to this number with no final status yet, young enough to be live. The dial reads it under its
  // advisory lock, so an earlier decision's attempt is in it. A lead's call counts the calls of every lead sharing a
  // number with it (one person).
  const linked = input.leadId ? sql` OR (a.source = 'list' AND a.source_ref IN (SELECT o.lead_id FROM lead_numbers mine JOIN lead_numbers o ON o.e164 = mine.e164
    WHERE mine.lead_id = ${input.leadId}))` : sql``;
  const [open] = input.to ? await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM outbound_attempts a WHERE a.client_id = ${input.clientId}
    AND (a.to_e164 = ${input.to}${linked}) AND a.id IS DISTINCT FROM ${input.exceptAttemptId} AND a.placement <> 'never-executed' AND a.ended_at IS NULL
    AND ${attemptMayBeLiveSql("a", sql`${at.toISOString()}::timestamptz`, IN_PROGRESS_SLACK_SECONDS)}`) : [{ n: 0 }];
  // A lead held for a person is held whatever list it is on now.
  const [lead] = input.leadId ? await tx.select({ state: leads.state, verdict: leads.verdict, fennecContactId: leads.fennecContactId,
    growthActive: leads.growthActive,
    growthAnsweredAt: leads.growthAnsweredAt,
  }).from(leads).where(eq(leads.id, input.leadId)) : [];
  const windowAt = salesClock ? salesClock(at) : at;
  return { at, facts: { outboundCountries: settings.countries, homeCountry: settings.homeCountry, specialRateNumbers: settings.specialRateNumbers, enabledPurposes: team ? settings.purposes[team] : [], ...(team ? { team } : {}),
    anyNumber: settings.anyNumber,
    ownNumbers: own.map(n => n.e164),
    selfDialE164: outbound.selfDialE164, instanceDriver: driverConfig().id,
    callerId: line ? { numberId: line.id, clientId: line.clientId, driver: line.driver } : null,
    suppression: { matched: matched.map(m => ({ id: m.id, version: Number(m.version), scope: m.scope })), version: Number(version.v) },
    ...(fennec ? { fennec: { linked: true, answeredAt: fennec.answered_at ? new Date(fennec.answered_at).toISOString() : null } } : {}),
    // 0107: a row Growth's outreach fed: Growth's answer, asked just before the dial (`askGrowthBeforeDial`).
    ...(lead?.fennecContactId ? { growth: { active: lead.growthActive, answeredAt: lead.growthAnsweredAt ? new Date(lead.growthAnsweredAt).toISOString() : null } } : {}),
    window: spec ? evaluateCalendar(spec, at) : null,
    salesWindow: await salesWindowAt(tx, input.tenantId, windowAt),
    // A number abroad is timed in its own zone too.
    calleeZones: calleeZones(input.to ? countryOf(input.to) : null, settings.homeCountry),
    sales,
    relationship: await relationshipFacts(tx, { ...input, at }),
    // A `requested-time` basis waives the sales window only for a callback the engine read, inside its slot.
    requestedTime: await requestedSlot(tx, { ...input, evidence: input.evidence ?? null }),
    bounds: { liveOutbound: bounds.live, liveOriginations: bounds.live + bounds.external, recent: bounds.recent, limits: await boundsLimits(tx, input) },
    openCalls: Number(open.n),
    ...(input.leadId ? { leadHeld: !!lead && (lead.state === "blocked" || lead.verdict === "held") } : {}),
    ...(input.campaign ? { campaign: await campaignFacts(tx, { ...input.campaign, clientId: input.clientId, to: input.to, exceptAttemptId: input.exceptAttemptId, at }) } : {}) } };
}

async function boundsLimits(tx: Tx, input: { tenantId: string; clientId: string }) {
  const l = await effectiveLimits(tx, input.tenantId, input.clientId);
  return { liveCalls: l.liveCalls, originations: l.originations, dialsPerDay: l.dialsPerDay };
}

/** With the holidays and the line's declared closed days it depends on. */
export async function salesWindowAt(tx: Tx, tenantId: string, at: Date): Promise<SalesWindowVerdict> {
  const days = salesHolidayDates(at);
  const holidays = await tx.execute<{ date: string; name: string; known: boolean }>(sql`SELECT to_char(date, 'YYYY-MM-DD') AS date, name, TRUE AS known
    FROM public_holidays WHERE holiday_set = ${SA_SALES_PROFILE.holidaySet} AND date IN (${days.today}::date, ${days.yesterday}::date)`);
  const [known] = await tx.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM public_holidays WHERE holiday_set = ${SA_SALES_PROFILE.holidaySet}
    AND date >= make_date(${days.year}, 1, 1) AND date < make_date(${days.year + 1}, 1, 1)) AS yes`);
  // Review I3: the line's own declared closed days (Settings → Hours: an election day) close the sales profile too.
  const closed = await tx.execute<{ date: string; reason: string | null }>(sql`SELECT to_char(d.date, 'YYYY-MM-DD') AS date, d.reason FROM calendar_days d
    JOIN calendars c ON c.id = d.calendar_id WHERE c.tenant_id = ${tenantId} AND d.kind = 'closed' AND d.date IN (${days.today}::date, ${days.yesterday}::date)`);
  return salesWindow(at, new Map(holidays.map(h => [h.date, h.name])), known.yes, new Map(closed.map(d => [d.date, d.reason])));
}

/**
 * What a sales call's basis is read from, for every purpose, so every row says what it saw. The own-sales setting
 * counts only where this instance allows it, and only for the client it names. A consent record counts only on its
 * call's own recording. A "no" is sticky on its own call: only a later answered, recorded call can bring new consent.
 */
export async function salesFacts(tx: Tx, input: { tenantId: string; clientId: string; to: string | null }, at: Date): Promise<AdmissionFacts["sales"]> {
  const [own] = outbound.ownB2bSales ? await tx.execute<{ id: string; state: string; expires_at: Date | null; client_id: string | null }>(sql`SELECT id, state,
    expires_at, client_id FROM admission_overrides WHERE tenant_id = ${input.tenantId} AND kind = 'own-b2b-sales' ORDER BY set_at DESC, id DESC LIMIT 1`) : [];
  const ownB2b = own?.state === "on" && (!own.expires_at || new Date(own.expires_at) > at) && own.client_id === input.clientId
    ? { overrideId: own.id, clientId: own.client_id } : null;
  if (!input.to) return { ownB2b, consent: null, existingCustomer: null, registryClearedUntil: null };
  const [latest] = await tx.execute<{ id: string; outcome: "given" | "refused"; refused_id: string | null }>(sql`SELECT c.id, c.outcome,
      (SELECT r.id FROM consent_records r WHERE r.interaction_id = c.interaction_id AND r.e164 = c.e164 AND r.kind = 'consent' AND r.outcome = 'refused'
        AND r.recording_id IS NOT NULL ORDER BY r.recorded_at, r.id LIMIT 1) AS refused_id
    FROM consent_records c WHERE c.tenant_id = ${input.tenantId} AND c.client_id = ${input.clientId} AND c.e164 = ${input.to} AND c.kind = 'consent'
      AND c.source = 'on-call' AND c.recording_id IS NOT NULL AND c.offset_ms IS NOT NULL
    ORDER BY c.recorded_at DESC, c.id DESC LIMIT 1`);
  const consent = latest ? (latest.refused_id ? { id: latest.refused_id, outcome: "refused" as const } : { id: latest.id, outcome: latest.outcome }) : null;
  const [customer] = await tx.execute<{ id: string }>(sql`SELECT id FROM consent_records WHERE tenant_id = ${input.tenantId} AND client_id = ${input.clientId}
    AND e164 = ${input.to} AND kind = 'existing-customer' AND outcome = 'given' ORDER BY recorded_at DESC, id DESC LIMIT 1`);
  const [cleared] = await tx.execute<{ until: Date }>(sql`SELECT cleared_until AS until FROM registry_clearances
    WHERE tenant_id = ${input.tenantId} AND e164 = ${input.to} AND cleared_until > ${at.toISOString()}::timestamptz ORDER BY cleared_until DESC LIMIT 1`);
  return { ownB2b, consent, existingCustomer: customer ? { id: customer.id } : null,
    registryClearedUntil: cleared ? new Date(cleared.until).toISOString() : null };
}

/**
 * The client's latest call in from the number (within 90 days), and the inbound call the dial cites, counted only
 * when it IS an inbound call of this client from this number.
 */
export async function relationshipFacts(tx: Tx, input: { tenantId: string; clientId: string; to: string | null; at: Date; evidence?: AdmissionEvidence | null }):
  Promise<AdmissionFacts["relationship"]> {
  if (!input.to) return { lastInbound: null, cited: null };
  const [last] = await tx.execute<{ id: string; started_at: Date }>(sql`SELECT i.id, i.started_at FROM interactions i
    JOIN caller_numbers cn ON cn.interaction_id = i.id AND cn.number_class = 'presented' AND cn.e164 = ${input.to}
    WHERE i.tenant_id = ${input.tenantId} AND i.client_id = ${input.clientId} AND i.direction = 'inbound'
      AND i.started_at > ${input.at.toISOString()}::timestamptz - ${SERVICE_CONTACT_DAYS} * interval '1 day'
    ORDER BY i.started_at DESC LIMIT 1`);
  const citedId = input.evidence?.kind === "inbound-contact" ? input.evidence.interactionId : null;
  const [cited] = citedId ? await tx.execute<{ id: string; started_at: Date }>(sql`SELECT i.id, i.started_at FROM interactions i
    JOIN caller_numbers cn ON cn.interaction_id = i.id AND cn.number_class = 'presented' AND cn.e164 = ${input.to}
    WHERE i.id = ${citedId} AND i.tenant_id = ${input.tenantId} AND i.client_id = ${input.clientId} AND i.direction = 'inbound'`) : [];
  return { lastInbound: last ? { interactionId: last.id, at: new Date(last.started_at).toISOString() } : null, cited: cited ? { interactionId: cited.id, at: new Date(cited.started_at).toISOString() } : null };
}

/**
 * What the dial pad needs to choose its default purpose: a call in within 30 days ("Returning a call"), and whether
 * the number is a known customer. Read-only; the dial decides again.
 */
export async function dialBasis(args: { tenantId: string; clientId: string; to: string }): Promise<{ recentContact: boolean; knownCustomer: boolean }> {
  const n = normaliseDialled(args.to, (await readCallingSettings(db, args.tenantId)).homeCountry);
  if (!n.ok) return { recentContact: false, knownCustomer: false };
  return db.transaction(async tx => {
    const [clock] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
    const at = new Date(clock.at);
    const { lastInbound } = await relationshipFacts(tx, { tenantId: args.tenantId, clientId: args.clientId, to: n.e164, at });
    const [customer] = await tx.execute(sql`SELECT 1 FROM consent_records WHERE tenant_id = ${args.tenantId} AND client_id = ${args.clientId} AND e164 = ${n.e164}
      AND kind = 'existing-customer' AND outcome = 'given' LIMIT 1`);
    const age = lastInbound ? at.getTime() - Date.parse(lastInbound.at) : Infinity;
    return { recentContact: age <= REPLY_CONTACT_DAYS * 86_400_000, knownCustomer: !!customer || age <= SERVICE_CONTACT_DAYS * 86_400_000 };
  });
}

/**
 * A line named for the call is used as it is: the tenant's, on this driver, or there is no line. With none named: a
 * line in the callee's country, else the lowest STORED price (never looked up here), else the fallback line, else the
 * oldest, always among the fallback line's client's lines. With `clientId`, a chosen line of another client is no
 * line: a call is never made on another client's number. The dial prices the call from the line returned here, so the
 * two can't disagree. Read-only.
 */
export async function dialLine(q: DbOrTx, tenantId: string, fromNumberId: string | null, to: string | null = null, clientId: string | null = null):
  Promise<(typeof numbers.$inferSelect & { reason: LineReason }) | undefined> {
  const driver = driverConfig().id;
  const lines = await q.select().from(numbers).where(and(eq(numbers.tenantId, tenantId), eq(numbers.driver, driver),
    ...(fromNumberId ? [eq(numbers.id, fromNumberId)] : []), ...(clientId ? [eq(numbers.clientId, clientId)] : []))).orderBy(numbers.createdAt, numbers.id);
  if (fromNumberId) return lines[0] && { ...lines[0], reason: "chosen" };
  const settings = await readCallingSettings(q, tenantId);
  let candidates = lines;
  // An idle fallback must never silently move a dial to another client.
  if (!clientId && settings.defaultNumberId && !lines.some(n => n.id === settings.defaultNumberId)) {
    const [old] = await q.select({ clientId: numbers.clientId }).from(numbers)
      .where(and(eq(numbers.tenantId, tenantId), eq(numbers.id, settings.defaultNumberId)));
    if (!old) return undefined;
    candidates = lines.filter(n => n.clientId === old.clientId);
  }
  return chooseLine(candidates, settings.defaultNumberId, to,
    async (line, number) => (await prefixRate(q, driver, number.country, number.e164, line.e164))?.usdPerMin ?? null, settings.homeCountry);
}

/**
 * Preview and actual list calls share the saved caller ID. After a provider change, a line is chosen by destination
 * within that number's client. A missing ID stays refused, and a manual dial never substitutes another line.
 */
export async function listDialLine(q: DbOrTx, tenantId: string, fromNumberId: string | null, to: string | null) {
  if (!fromNumberId) return dialLine(q, tenantId, null, to);
  const [saved] = await q.select().from(numbers).where(and(eq(numbers.tenantId, tenantId), eq(numbers.id, fromNumberId)));
  if (!saved) return undefined;
  if (saved.driver === driverConfig().id) return { ...saved, reason: "chosen" as const };
  return dialLine(q, tenantId, null, to, saved.clientId);
}

/** Append-only. */
export async function recordAdmission(tx: Tx, input: AdmissionInput, verdict: AdmissionVerdict,
  links: { interactionId: string | null; attemptId: string | null }): Promise<string> {
  const id = newId("pol");
  await tx.insert(callAdmissions).values({ id, tenantId: input.tenantId, clientId: input.clientId, interactionId: links.interactionId, attemptId: links.attemptId,
    phase: input.phase, purpose: input.purpose, toE164: input.to, fromNumberId: input.fromNumberId, verdict: verdict.verdict, reasons: verdict.reasons,
    profileVersion: verdict.profileVersion, suppressionVersion: verdict.suppressionVersion,
    windowVerdict: verdict.windowVerdict ? { ...verdict.windowVerdict } : null, evidence: verdict.evidence });
  return id;
}

/**
 * Why we may call this number. Read from the attempt each time, so the join and the fence record the basis the dial
 * did, and a call back counts only when the item is this client's and its caller is the number dialled: never on the
 * browser's word.
 */
export async function attemptEvidence(tx: Tx, attempt: Pick<Attempt, "source" | "sourceRef" | "tenantId" | "clientId" | "toE164">): Promise<AdmissionEvidence | null> {
  // Read from the lead, never the browser.
  if (attempt.source === "list") {
    const s = attempt.sourceRef ? await listSource(tx, { leadId: attempt.sourceRef, tenantId: attempt.tenantId, clientId: attempt.clientId, to: attempt.toE164 }) : null;
    return s ? listBasis(s).evidence : null;
  }
  if (attempt.source === "callback" && attempt.sourceRef) {
    const [cb] = await tx.select().from(callbacks).where(and(eq(callbacks.id, attempt.sourceRef), eq(callbacks.tenantId, attempt.tenantId),
      eq(callbacks.clientId, attempt.clientId), eq(callbacks.e164, attempt.toE164)));
    return cb ? callbackBasis(tx, cb) : null;
  }
  if (attempt.source !== "worklist" || !attempt.sourceRef) return null;
  const [item] = await tx.select({ interactionId: worklistItems.interactionId }).from(worklistItems)
    .innerJoin(callerNumbers, eq(callerNumbers.interactionId, worklistItems.interactionId))
    .where(and(eq(worklistItems.id, attempt.sourceRef), eq(worklistItems.tenantId, attempt.tenantId), eq(worklistItems.clientId, attempt.clientId),
      eq(callerNumbers.e164, attempt.toE164)));
  return item ? { kind: "inbound-contact", interactionId: item.interactionId } : null;
}

/** The ATTEMPT's own campaign, even if its list has moved since, and its lead. */
export function attemptCampaign(attempt: Pick<Attempt, "campaignId" | "source" | "sourceRef">): AdmissionInput["campaign"] {
  return attempt.campaignId && attempt.source === "list" && attempt.sourceRef ? { campaignId: attempt.campaignId, leadId: attempt.sourceRef } : null;
}

/** A call a person chose to make, one number at a time, is every call but a list's. */
export function attemptManual(attempt: Pick<Attempt, "source">): boolean {
  return attempt.source !== "list";
}

export function attemptLead(attempt: Pick<Attempt, "source" | "sourceRef">): string | null {
  return attempt.source === "list" ? attempt.sourceRef : null;
}

export async function attemptList(tx: Tx, attempt: Pick<Attempt, "source" | "sourceRef" | "tenantId" | "clientId" | "toE164">): Promise<AdmissionInput["list"]> {
  if (attempt.source !== "list" || !attempt.sourceRef) return null;
  const s = await listSource(tx, { leadId: attempt.sourceRef, tenantId: attempt.tenantId, clientId: attempt.clientId, to: attempt.toE164 });
  return s ? listBasis(s).list : null;
}

/**
 * A time the callee asked for is `requested-time` evidence, which waives the SA sales hours inside its slot; else a
 * callback booked on a call they made to us cites that call; else the purpose's own basis decides.
 */
async function callbackBasis(tx: Tx, cb: typeof callbacks.$inferSelect): Promise<AdmissionEvidence | null> {
  if (cb.requested) return { kind: "requested-time", callbackId: cb.id };
  const [origin] = await tx.select({ direction: interactions.direction }).from(interactions).where(eq(interactions.id, cb.interactionId));
  return origin?.direction === "inbound" ? { kind: "inbound-contact", interactionId: cb.interactionId } : null;
}

/**
 * Read from the callback itself, never the browser: this client's, for this number, booked as the callee's own time.
 * Null otherwise.
 */
async function requestedSlot(tx: Tx, input: { tenantId: string; clientId: string; to: string | null; evidence: AdmissionEvidence | null }):
  Promise<AdmissionFacts["requestedTime"]> {
  if (input.evidence?.kind !== "requested-time" || !input.to) return null;
  const [cb] = await tx.select({ id: callbacks.id, dueAt: callbacks.dueAt }).from(callbacks).where(and(eq(callbacks.id, input.evidence.callbackId),
    eq(callbacks.tenantId, input.tenantId), eq(callbacks.clientId, input.clientId), eq(callbacks.e164, input.to), eq(callbacks.requested, true)));
  if (!cb) return null;
  const due = new Date(cb.dueAt).getTime();
  return { callbackId: cb.id, from: new Date(due - REQUESTED_SLOT_BEFORE_MINUTES * 60_000).toISOString(),
    until: new Date(due + REQUESTED_SLOT_AFTER_MINUTES * 60_000).toISOString() };
}

/**
 * Its call ended without reaching anyone, so the callback goes back to `due` for whoever may call it. Its wrap-up
 * settles an answered one.
 */
async function returnDialledCallback(d: Decision, scope: Scope, outcome: string): Promise<void> {
  const back = await d.tx.update(callbacks).set({ state: "due", takenBy: null, takenAt: null, updatedAt: sql`clock_timestamp()` })
    .where(and(eq(callbacks.dialledInteractionId, scope.interactionId), eq(callbacks.state, "dialled")))
    .returning({ id: callbacks.id, tenantId: callbacks.tenantId, clientId: callbacks.clientId, interactionId: callbacks.interactionId });
  for (const cb of back) await d.event("callback.returned", { callbackId: cb.id, outboundInteractionId: scope.interactionId, outcome },
    { tenantId: cb.tenantId, clientId: cb.clientId, interactionId: cb.interactionId });
}

async function admitAttempt(tx: Tx, attempt: Attempt, phase: "decision" | "fence"): Promise<{ id: string; verdict: AdmissionVerdict; input: AdmissionInput }> {
  const evidence = await attemptEvidence(tx, attempt);
  const campaign = attemptCampaign(attempt);
  const { at, facts } = await admissionFacts(tx, { tenantId: attempt.tenantId, clientId: attempt.clientId, to: attempt.toE164,
    fromNumberId: attempt.fromNumberId, exceptAttemptId: attempt.id, agentSessionId: attempt.agentSessionId, evidence, campaign, leadId: attemptLead(attempt) });
  const list = await attemptList(tx, attempt);
  const input: AdmissionInput = { phase, at, tenantId: attempt.tenantId, clientId: attempt.clientId, purpose: attempt.purpose as Purpose,
    to: attempt.toE164, fromNumberId: attempt.fromNumberId, evidence, manual: attemptManual(attempt), ...(list ? { list } : {}), ...(campaign ? { campaign } : {}) };
  const verdict = admitCall(input, facts);
  return { id: await recordAdmission(tx, input, verdict, { interactionId: attempt.interactionId, attemptId: attempt.id }), verdict, input };
}

type DialRefusal = "stale_session" | "busy" | "outbound_unsupported" | "outbound_off" | "admission_refused" | "bounds"
  | "item_not_found" | "already_claimed" | "item_done" | "withheld"
  | "source_mismatch"
  | "lead_not_found" | "not_yours" | "list_not_ready" | "number_inactive";
export type DialResult =
  | { status: "dialling"; interactionId: string; attemptId: string; joinToken: string; joinTokenId: string; expiresAt: string; to: string;
    line: { label: string | null; e164: string } }
  | { status: "refused"; reason: DialRefusal; detail?: string;
    country?: string };
export type DialArgs = { userId: string; agentSessionId: string; generation: number; to: string;
  fromNumberId?: string | null; purpose: Purpose; source: "dialpad" | "worklist" | "callback" | "list" | "fennec"; sourceRef?: string | null;
  /** Take the number locks without waiting: one held by another decision refuses `in_progress` (a power step). */
  noWait?: boolean };

export function dialSwitches(): DialResult | null {
  if (!outbound.on) return { status: "refused", reason: "outbound_off" };
  // A driver with no evidence of outbound calls refuses them before anything is decided.
  if (!placesOutbound()) return { status: "refused", reason: "outbound_unsupported" };
  return null;
}

export async function dialDecision(owner: EngineLease, args: DialArgs): Promise<DialResult> {
  return dialSwitches() ?? withDestinationRate(() => decide(owner, d => dialInDecision(d, args)));
}

/**
 * On a driver whose unrated bound is no ceiling (Twilio), a dial to a country with no rate is refused, and a look-up
 * starts in the background so the next press finds it. No provider read ever runs inside the request. Every dial goes
 * through this.
 */
export async function withDestinationRate<R extends { status: string }>(run: () => Promise<R>): Promise<R | DialResult> {
  const result = await run();
  if (result.status !== "refused" || (result as { detail?: string }).detail !== "unrated_destination") return result;
  void warmTerminationRate(driverConfig().id, (result as { country?: string }).country);
  return { status: "refused", reason: "bounds", detail: "rate_unavailable" };
}

/** The dial decision's body, inside a decision the caller holds (the dial pad's own, or a call back's claim + dial). */
export async function dialInDecision(d: Decision, args: DialArgs): Promise<DialResult> {
  {
    const { tx } = d;
    const [session] = await tx.select().from(agentSessions).where(eq(agentSessions.id, args.agentSessionId)).for("update");
    if (!session || session.userId !== args.userId || session.state !== "active" || session.generation !== args.generation)
      return { status: "refused", reason: "stale_session" } as const;
    // One call at a time: on a call (or joining one), an outbound attempt still open, or a lead's offline queued.
    const [busy] = await tx.execute<{ yes: boolean }>(sql`SELECT (${onCallSql(session.id)} OR EXISTS (SELECT 1 FROM outbound_attempts a
      JOIN interactions i ON i.id = a.interaction_id AND i.state = 'live' WHERE a.agent_session_id = ${session.id} AND a.ended_at IS NULL)) AS yes`);
    if (busy.yes || session.pendingOfflineAt) return { status: "refused", reason: "busy", ...(session.pendingOfflineAt ? { detail: "pending_offline" } : {}) } as const;
    // The line: the one chosen (the tenant's, on this instance's driver); else, by the number dialled, a line in the
    // callee's country, else the lowest stored price to it, else Settings → Calling's fallback line, else the oldest
    // (`dialLine`). The call is priced from this line below, and goes out on it (the attempt's `from_number_id`).
    const choose = args.source === "list" ? listDialLine : dialLine;
    const line = await choose(tx, session.tenantId, args.fromNumberId ?? null, args.to);
    if (!line) return { status: "refused", reason: "admission_refused", detail: "no_line" } as const;
    const calling = await readCallingSettings(tx, session.tenantId);
    // A number typed without its country code is read in the tenant's home country.
    const dialled = normaliseDialled(args.to, calling.homeCountry);
    const to = dialled.ok ? dialled.e164 : null;
    // Decisions dialling the same person for the same client take turns, so the caps are always read with every earlier
    // attempt in them. A lead's call locks every number of the lead, in one order, so two never wait on each other.
    // `noWait` (a power step): a number held by another decision is refused `in_progress` at once.
    const lockNumbers = to ? [...new Set([to, ...(args.source === "list" && args.sourceRef ? (await tx.execute<{ e164: string }>(sql`SELECT e164
      FROM lead_numbers WHERE lead_id = ${args.sourceRef}`)).map(r => r.e164) : [])])].sort() : [];
    for (const n of lockNumbers) {
      const key = `dial:${line.clientId}:${n}`;
      if (!args.noWait) { await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`); continue; }
      const [got] = await tx.execute<{ ok: boolean }>(sql`SELECT pg_try_advisory_xact_lock(hashtext(${key})) AS ok`);
      if (!got.ok) return { status: "refused", reason: "admission_refused", detail: "in_progress" } as const;
    }
    // A `worklist` source is the browser's claim, checked here: this client's item, its caller the number dialled, open
    // or already hers, and only then is its call the basis ("they called us"). Anything else is refused before anything
    // is decided. A call back (`callBack`) passes the same check.
    let evidence: AdmissionEvidence | null = null, listed: AdmissionInput["list"] = null;
    // A lead on a campaign's list is a campaign call: its campaign's rules (rule 9), ring time and outcome set.
    let campaign: typeof campaigns.$inferSelect | null = null;
    if (args.source === "worklist") {
      const [item] = args.sourceRef && to ? await tx.select({ interactionId: worklistItems.interactionId, state: worklistItems.state, claimedBy: worklistItems.claimedBy })
        .from(worklistItems).innerJoin(callerNumbers, eq(callerNumbers.interactionId, worklistItems.interactionId))
        .where(and(eq(worklistItems.id, args.sourceRef), eq(worklistItems.tenantId, session.tenantId), eq(worklistItems.clientId, line.clientId),
          eq(callerNumbers.e164, to))) : [];
      if (!item || item.state === "done" || (item.claimedBy && item.claimedBy !== args.userId)) return { status: "refused", reason: "source_mismatch" } as const;
      evidence = { kind: "inbound-contact", interactionId: item.interactionId };
    } else if (args.source === "callback") {
      // A scheduled callback (`lib/engine/callbacks.ts` `dialCallback` holds its row locked and checked who may call it):
      // this client's, for the number dialled, due: or this agent's own whose last call is over.
      const [cb] = args.sourceRef && to ? await tx.select().from(callbacks).where(and(eq(callbacks.id, args.sourceRef), eq(callbacks.tenantId, session.tenantId),
        eq(callbacks.clientId, line.clientId), eq(callbacks.e164, to))) : [];
      if (!cb || !(cb.state === "due" || (cb.state === "dialled" && cb.takenBy === args.userId))
        || (cb.ownerKind === "user" && cb.ownerUserId !== args.userId)) return { status: "refused", reason: "source_mismatch" } as const;
      evidence = await callbackBasis(tx, cb);
    } else if (args.source === "list") {
      // A lead this agent holds on a ready list, the number one of its active numbers; its list says the kind of call
      // (`dialLead` passes it), and the row's existing-customer record is its evidence.
      const s = args.sourceRef && to ? await listSource(tx, { leadId: args.sourceRef, tenantId: session.tenantId, clientId: line.clientId, to }) : null;
      if (!s) return { status: "refused", reason: "source_mismatch" } as const;
      if (s.lead.state !== "previewing" || s.lead.claimedBy !== args.userId) return { status: "refused", reason: "not_yours" } as const;
      if (s.list.state !== "ready") return { status: "refused", reason: "list_not_ready" } as const;
      if (!s.number.active || s.list.purpose !== args.purpose) return { status: "refused", reason: "number_inactive" } as const;
      ({ evidence, list: listed } = { evidence: listBasis(s).evidence, list: listBasis(s).list });
      if (s.list.campaignId) [campaign] = await tx.select().from(campaigns).where(eq(campaigns.id, s.list.campaignId));
    } else if (args.source === "fennec") {
      // Typed into the pad by Fennec's "Call with Cape", pressed by the agent: a dial-pad call in every rule (no basis is
      // claimed); `sourceRef` is the Fennec contact it lands on, an id and never a person.
      if (args.sourceRef && !/^[A-Za-z0-9_.:-]{1,120}$/.test(args.sourceRef)) return { status: "refused", reason: "source_mismatch" } as const;
    } else if (args.source !== "dialpad") return { status: "refused", reason: "source_mismatch" } as const;
    const campaignRef = campaign && listed ? { campaignId: campaign.id, leadId: listed.leadId } : null;
    const { at, facts } = await admissionFacts(tx, { tenantId: session.tenantId, clientId: line.clientId, to, fromNumberId: line.id, exceptAttemptId: null,
      agentSessionId: session.id, evidence, campaign: campaignRef, leadId: listed?.leadId ?? null });
    const input: AdmissionInput = { phase: "decision", at, tenantId: session.tenantId, clientId: line.clientId, purpose: args.purpose, to, fromNumberId: line.id,
      evidence, manual: attemptManual(args), ...(listed ? { list: listed } : {}), ...(campaignRef ? { campaign: campaignRef } : {}) };
    const verdict = admitCall(input, facts);
    const admissionId = await recordAdmission(tx, input, verdict, { interactionId: null, attemptId: null });
    if (verdict.verdict === "refused") {
      const first = verdict.reasons[0];
      return { status: "refused", reason: first === "concurrency" || first === "daily_limit" ? "bounds" : "admission_refused", detail: first } as const;
    }
    // No termination rate on a driver with no ceiling: refused after the lawful-call checks (the DNC list, the hours), so
    // nothing is looked up for a call they refuse; `withDestinationRate` starts the look-up.
    if (dialled.ok && !unratedIsBounded(driverConfig().id) && !(await terminationRated(tx, driverConfig().id, dialled.country)))
      return { status: "refused", reason: "bounds", detail: "unrated_destination", country: dialled.country ?? undefined } as const;
    // The call's leg and its bounded maximum must fit every scope (the client's day, the provider account's cap, the live
    // legs), or nothing is written. Held below, once its rows exist.
    const ringSeconds = campaign?.ringSeconds ?? OUTBOUND_RING_SECONDS;
    const maxSeconds = calling.maxCallMinutes * 60;
    const spend = await outboundQuote(tx, dialled.ok ? dialled : { country: null, kind: "unknown" }, originOf(countryOf(line.e164), dialled.ok ? dialled.country : null),
      ringSeconds, maxSeconds, dialled.ok ? { to: dialled.e164, from: line.e164 } : undefined);
    const room = await headroom(tx, { subjectClass: "outbound-customer", tenantId: session.tenantId, clientId: line.clientId, spend });
    if (room) {
      await d.event("reservation.refused", { ...room, subjectClass: "outbound-customer", quote: spend, agentSessionId: session.id },
        { tenantId: session.tenantId, clientId: line.clientId });
      return boundsRefusal(room, spend);
    }
    const interactionId = newId("int"), mediaSessionId = newId("med"), attemptId = newId("att");
    const scope = { tenantId: session.tenantId, clientId: line.clientId, interactionId };
    await tx.insert(interactions).values({ id: interactionId, ...scope, direction: "outbound", routingGeneration: 1, numberId: line.id });
    await tx.insert(resources).values({ id: interactionId, kind: "interaction", conflictClass: "ordinary" });
    await tx.insert(mediaSessions).values({ id: mediaSessionId, interactionId, kind: "outbound-prejoin" });
    await tx.insert(resources).values({ id: mediaSessionId, kind: "media_session", conflictClass: "ordinary" });
    // At the version it has now. An archived set falls back to the built-in.
    const setId = campaign?.outcomeSetId ?? calling.outcomeSetId;
    const [set] = setId ? await tx.select({ id: outcomeSets.id, version: outcomeSets.version }).from(outcomeSets)
      .where(and(eq(outcomeSets.id, setId), ...(campaign ? [] : [isNull(outcomeSets.archivedAt)]))) : [];
    await tx.insert(outboundAttempts).values({ id: attemptId, ...scope, agentSessionId: session.id, toE164: to!, fromNumberId: line.id,
      purpose: args.purpose, source: args.source, sourceRef: args.sourceRef ?? null, admissionId, ringSeconds, maxSeconds,
      ...(campaign ? { campaignId: campaign.id } : {}), ...(set ? { outcomeSetId: set.id, outcomeSetVersion: set.version } : {}) });
    // Written by the inbound path's own normaliser and key, so a call back and a call in find each other in caller
    // history.
    await recordCallerNumber(tx, interactionId, to);
    const held = await holdReservations(tx, { subjectClass: "outbound-customer", subjectRef: attemptId, tenantId: session.tenantId, clientId: line.clientId,
      interactionId, attemptId, spend, maxSeconds: outboundExposureSeconds(ringSeconds, maxSeconds) });
    // The headroom above was read under the same locks: a refusal here is a defect, never a race.
    if ("refused" in held) throw new Error(`reservation_refused_after_headroom:${held.refused.class}`);
    const minted = await mintJoinToken({ interactionId, mediaSessionId, tenantId: session.tenantId, agentSessionId: session.id,
      agentSessionGeneration: session.generation, routingGeneration: 1 }, tx);
    await d.event("outbound.dial_committed", { attemptId, numberId: line.id, purpose: args.purpose, source: args.source, admissionId, mediaSessionId,
      agentSessionId: session.id, joinTokenId: minted.id, kind: dialled.ok ? dialled.kind : null, ...(campaign ? { campaignId: campaign.id, ringSeconds } : {}) },
      { ...scope, routingGeneration: 1, agentSessionGeneration: session.generation });
    return { status: "dialling", interactionId, attemptId, joinToken: minted.token, joinTokenId: minted.id, expiresAt: minted.expiresAt.toISOString(),
      to: dialled.ok ? dialled.display : to!, line: { label: line.label, e164: line.e164 } } as const;
  }
}

async function attemptOf(tx: Tx, interactionId: string): Promise<Attempt | undefined> {
  const [a] = await tx.select().from(outboundAttempts).where(eq(outboundAttempts.interactionId, interactionId))
    .orderBy(desc(outboundAttempts.createdAt)).limit(1).for("update");
  return a;
}
const scopeOf = (a: Attempt): Scope => ({ tenantId: a.tenantId, clientId: a.clientId, interactionId: a.interactionId });

/**
 * Admission runs again, and the customer is committed and dialled, or, refused, nothing is placed and her room is
 * ended.
 */
export async function onOutboundAgentJoined(d: Decision, admission: typeof admissions.$inferSelect, causedByObservationId: string | null): Promise<void> {
  const { tx } = d;
  const [room] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, admission.mediaSessionId));
  if (room?.kind !== "outbound-prejoin") return;
  const attempt = await attemptOf(tx, admission.interactionId);
  const [leg] = await tx.select().from(legs).where(eq(legs.id, admission.legId!));
  if (!attempt || attempt.placement !== "pending" || attempt.legId || attempt.endedAt || leg?.agentSessionId !== attempt.agentSessionId) return;
  const scope = scopeOf(attempt);
  const [late] = await tx.execute<{ yes: boolean }>(sql`SELECT ${attempt.createdAt.toISOString()}::timestamptz
    + ${AGENT_JOIN_LIMIT_SECONDS} * interval '1 second' <= clock_timestamp() AS yes`);
  if (late.yes) return endUnplaced(d, attempt, "agent-not-joined");
  if (!outbound.on || !placesOutbound()) return endUnplaced(d, attempt, "outbound-off");
  const { id: admissionRow, verdict } = await admitAttempt(tx, attempt, "decision");
  if (verdict.verdict === "refused") return endUnplaced(d, attempt, verdict.reasons[0]);
  const [line] = await tx.select({ e164: numbers.e164 }).from(numbers).where(eq(numbers.id, attempt.fromNumberId));
  const legId = newId("leg"), customerAdmissionId = newId("adm"), operationId = newId("opr"), commandId = newId("cmd");
  await tx.insert(legs).values({ id: legId, interactionId: attempt.interactionId, tenantId: attempt.tenantId, role: "customer", state: "pending", attemptId: attempt.id });
  await tx.insert(resources).values({ id: legId, kind: "leg", conflictClass: "ordinary" });
  // The conflict set is the new leg alone, as for the external leg: an origination left uncertain must not fence the
  // room the agent is already in.
  const expectations = await d.revise([{ resourceId: legId, kind: "leg", observedRevision: 0, barrierSeq: 0 }]);
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "originate-outbound-leg", effectObservation: "member.joined",
    effectDeadline: sql`clock_timestamp() + ${OUTBOUND_EFFECT_SECONDS} * interval '1 second'` });
  await tx.insert(admissions).values({ id: customerAdmissionId, mediaSessionId: room.id, interactionId: attempt.interactionId, legId, operationId,
    routingGeneration: admission.routingGeneration, role: "customer", state: "admitted", muteUntilAdmitted: "no", decidedAt: sql`clock_timestamp()` });
  // The fence sends nothing unless they are still held or committed.
  const reservationRefs = await heldRefs(tx, attempt.id);
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: legId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations, fenceClass: "epoch-only",
    leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(), routingGeneration: admission.routingGeneration, agentSessionGeneration: null,
    campaignEpoch: null, claimId: null, reservationRefs, attemptId: attempt.id, deadlineTokenId: null,
    policyRef: admissionRow, dependsOn: [],
    deadline: sql`clock_timestamp() + ${OUTBOUND_DISPATCH_SECONDS} * interval '1 second'`,
    desiredEffect: { kind: "participant.originate", legId, mediaSessionId: room.id, admissionId: customerAdmissionId, planRevision: 1,
      attemptId: attempt.id, to: attempt.toE164, from: line.e164, fromNumberId: attempt.fromNumberId,
      ringTimeoutSeconds: attempt.ringSeconds, maxSeconds: attempt.maxSeconds ?? LEGACY_MAX_CALL_SECONDS, purpose: "outbound-customer" },
    effectClass: "generative-chargeable", conflictClass: "ordinary", priority: "normal", capabilityRefs: [] });
  await attachCommand(tx, attempt.id, commandId);
  await tx.update(outboundAttempts).set({ legId, dialCommittedAt: sql`clock_timestamp()` }).where(eq(outboundAttempts.id, attempt.id));
  await d.event("outbound.customer_dial_committed", { attemptId: attempt.id, legId, commandId, operationId, admissionId: admissionRow },
    { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
}

/**
 * No customer committed, or its origination provably never sent: the attempt is `never-executed` (not counted) and
 * the call is over.
 */
async function endUnplaced(d: Decision, attempt: Attempt, detail: string): Promise<void> {
  const { tx } = d;
  const scope = scopeOf(attempt);
  await tx.update(outboundAttempts).set({ placement: "never-executed", result: "not-placed", resultDetail: detail.slice(0, 200), endedAt: sql`clock_timestamp()` })
    .where(and(eq(outboundAttempts.id, attempt.id), isNull(outboundAttempts.endedAt)));
  // A join token still unspent joins nobody now.
  await tx.update(joinTokens).set({ usedAt: sql`clock_timestamp()` }).where(and(eq(joinTokens.interactionId, attempt.interactionId), isNull(joinTokens.usedAt)));
  if (attempt.legId) await releaseExternalLeg(d, scope, attempt.legId, `not-placed:${detail}`.slice(0, 200), "customer");
  // Nothing was placed: its leg and spend go back, on that proof alone.
  await releaseByProof(tx, { subjectRef: attempt.id }, `not-placed:${detail}`.slice(0, 200));
  await endAgentSide(d, scope);
  await d.event("outbound.not_placed", { attemptId: attempt.id, reason: detail }, scope);
  await closeOutbound(d, scope, "not-dialled", "not_dialled");
}

/** The agent's side of a call that will not connect: her admission withdrawn and her leg ended (her room ends with it). */
async function endAgentSide(d: Decision, scope: Scope): Promise<void> {
  const withdrawn = await d.tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
    .where(and(eq(admissions.interactionId, scope.interactionId), eq(admissions.role, "agent"), eq(admissions.state, "admitted")))
    .returning({ id: admissions.id });
  // Also an agent leg whose admission an earlier step withdrew but whose leg is not ended or ending yet.
  const others = await d.tx.select({ id: admissions.id }).from(admissions).innerJoin(legs, eq(legs.id, admissions.legId))
    .where(and(eq(admissions.interactionId, scope.interactionId), eq(admissions.role, "agent"), sql`${legs.state} <> 'ended'`));
  await terminateWithdrawnAgentLegs(d, scope, [...new Set([...withdrawn, ...others].map(a => a.id))]);
  // A room the agent never reached (no join applied) will never report its end: it is over now.
  const [joined] = await d.tx.execute(sql`SELECT 1 FROM observations o JOIN legs l ON l.id = o.leg_id
    WHERE l.interaction_id = ${scope.interactionId} AND o.type = 'member.joined' AND o.applied_at IS NOT NULL LIMIT 1`);
  if (!joined) await d.tx.update(mediaSessions).set({ state: "ended", endedAt: sql`clock_timestamp()` })
    .where(and(eq(mediaSessions.interactionId, scope.interactionId), eq(mediaSessions.state, "open")));
}

async function closeOutbound(d: Decision, scope: Scope, outcome: string, reason: string, causedByObservationId: string | null = null): Promise<void> {
  const [i] = await d.tx.select().from(interactions).where(eq(interactions.id, scope.interactionId)).for("update");
  if (!i) return;
  if (i.state === "live") {
    await d.tx.update(interactions).set({ state: "closed", closedAt: sql`clock_timestamp()` }).where(eq(interactions.id, i.id));
    await d.event("interaction.closed", { reason }, { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
    await onInteractionClosed(d, scope);
  }
  await recordOutcome(d, scope, i.outcome, outcome, causedByObservationId);
}
async function recordOutcome(d: Decision, scope: Scope, previous: string | null, outcome: string, causedByObservationId: string | null) {
  if (unansweredOutbound(outcome)) await returnDialledCallback(d, scope, outcome);
  if (previous === outcome) return;
  await d.tx.update(interactions).set({ outcome }).where(eq(interactions.id, scope.interactionId));
  await d.event(previous ? "interaction.outcome_amended" : "interaction.outcome_recorded", { outcome, previousOutcome: previous, direction: "outbound" },
    { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
  const a = await attemptOf(d.tx, scope.interactionId);
  if (a?.campaignId) await planLeadAfterAttempt(d, a.id);
}

export async function onOutboundRinging(d: Decision, legId: string, causedByObservationId: string): Promise<boolean> {
  const [leg] = await d.tx.select().from(legs).where(eq(legs.id, legId)).for("update");
  if (!leg?.attemptId) return false;
  const [a] = await d.tx.select().from(outboundAttempts).where(eq(outboundAttempts.id, leg.attemptId)).for("update");
  if (!a || a.ringStartedAt || a.endedAt) return true;
  await d.tx.update(outboundAttempts).set({ ringStartedAt: sql`clock_timestamp()` }).where(eq(outboundAttempts.id, a.id));
  if (leg.state === "pending") await d.tx.update(legs).set({ state: "ringing" }).where(eq(legs.id, leg.id));
  await d.event("outbound.ringing", { attemptId: a.id, legId }, { ...scopeOf(a), causedByObservationId });
  return true;
}

/** The origination is effected, the room becomes `main-customer`, and recording starts, once. */
export async function onOutboundAnswered(d: Decision, legId: string, evidence: "call-status" | "member.joined", causedByObservationId: string | null): Promise<boolean> {
  const { tx } = d;
  const [leg] = await tx.select().from(legs).where(eq(legs.id, legId)).for("update");
  if (!leg?.attemptId) return false;
  const [a] = await tx.select().from(outboundAttempts).where(eq(outboundAttempts.id, leg.attemptId)).for("update");
  if (!a || a.answeredAt || a.endedAt || leg.state === "ended") return true;
  const scope = scopeOf(a);
  // The answer is only connected if the agent is still in the room, joined. Without her the customer would answer into
  // silence and be recorded with nobody to end the call: the answer is recorded as what it was, and the customer leg is
  // ended at once (convergent): never promoted, never recorded, no rescue to a queue they did not call.
  const withAgent = await agentInRoom(tx, a.interactionId);
  await tx.update(outboundAttempts).set({ answeredAt: sql`clock_timestamp()`, placement: a.placement === "unknown" ? "placed" : a.placement,
    ...(withAgent ? {} : { resultDetail: "answered-without-agent" }) }).where(eq(outboundAttempts.id, a.id));
  await tx.update(legs).set({ state: "answered", answeredAt: sql`clock_timestamp()` }).where(eq(legs.id, leg.id));
  // The answer IS the origination's effect: settle it, so a join that follows takes the idempotent path.
  const [cmd] = await tx.select().from(commands).where(and(eq(commands.interactionId, a.interactionId), eq(commands.attemptId, a.id),
    sql`${commands.desiredEffect}->>'kind' = 'participant.originate'`)).for("update");
  if (cmd) {
    await acceptOnEvidence(tx, cmd.id, evidenceEntry("provider-callback", evidence, "answered", "effect-observed"));
    const [effected] = await tx.update(operations).set({ state: "effected", failureReason: null, settledAt: sql`clock_timestamp()` })
      .where(and(eq(operations.id, cmd.operationId), inArray(operations.state, ["planned", "in_flight", "failed"]))).returning({ id: operations.id });
    if (effected) await d.event("operation.effected", { operationId: cmd.operationId, commandId: cmd.id, evidence: evidence === "call-status" ? "call.answered" : "member.joined" },
      { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
  }
  if (!withAgent) {
    await d.event("outbound.answered_without_agent", { attemptId: a.id, legId, evidence }, { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
    await releaseExternalLeg(d, scope, legId, "answered-without-agent", "customer");
    // `releaseExternalLeg` withdraws only an admitted customer; a leg already released is still ended here.
    const [pending] = await tx.execute(sql`SELECT 1 FROM commands WHERE desired_effect->>'kind' = 'leg.terminate-obsolete'
      AND desired_effect->>'legId' = ${legId} AND state IN ('pending', 'submitted', 'accepted') LIMIT 1`);
    if (!pending) { await retireExpiredTerminations(d, legId); await queueTermination(d, scope, legId); }
    await endAgentSide(d, scope);
    return true;
  }
  const [room] = await tx.select().from(mediaSessions).where(and(eq(mediaSessions.interactionId, a.interactionId), eq(mediaSessions.kind, "outbound-prejoin"))).for("update");
  if (room) {
    await tx.update(mediaSessions).set({ kind: "main-customer" }).where(eq(mediaSessions.id, room.id));
    await d.event("session.promoted", { mediaSessionId: room.id, from: "outbound-prejoin", to: "main-customer", attemptId: a.id, evidence },
      { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
  }
  await d.event("outbound.answered", { attemptId: a.id, legId, evidence }, { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
  // Profile B on the customer's own call, from the answer: ringing is never recorded.
  await planRecording(d, scope, legId, causedByObservationId);
  return true;
}

/**
 * Its final call status, our own termination of it (`endedByUs`), or a read (`settledByRead`). For a call that never
 * connected, the room ends with it.
 */
export async function onOutboundLegEnded(d: Decision, legId: string, f: { callStatus: string; sipCause: string | null; answeredTime: string | null;
  endedByUs: boolean; causedByObservationId: string | null }): Promise<boolean> {
  const { tx } = d;
  const [leg] = await tx.select().from(legs).where(eq(legs.id, legId));
  if (!leg?.attemptId) return false;
  const [a] = await tx.select().from(outboundAttempts).where(eq(outboundAttempts.id, leg.attemptId)).for("update");
  if (!a || a.endedAt) return true;
  const scope = scopeOf(a);
  const answered = !!a.answeredAt || !!f.answeredTime;
  const result = outboundResult({ callStatus: f.callStatus, sipCause: f.sipCause, answered, endedByUs: f.endedByUs });
  const answeredAt = !a.answeredAt && f.answeredTime && Number.isFinite(Date.parse(f.answeredTime)) ? new Date(f.answeredTime) : null;
  // A final status about our leg is the provider's own word that the call existed: it was placed, whatever the
  // dispatch's own outcome said so far (unknown, or not yet read).
  await tx.update(outboundAttempts).set({ result, providerStatus: f.callStatus.slice(0, 40), sipCause: f.sipCause?.slice(0, 40) ?? null, endedAt: sql`clock_timestamp()`,
    placement: "placed", dispatchedAt: sql`COALESCE(dispatched_at, clock_timestamp())`, ...(answeredAt ? { answeredAt } : {}) }).where(eq(outboundAttempts.id, a.id));
  await tx.update(legs).set({ endCause: result }).where(eq(legs.id, legId));
  const [cmd] = await tx.select().from(commands).where(and(eq(commands.attemptId, a.id), sql`${commands.desiredEffect}->>'kind' = 'participant.originate'`));
  if (cmd && !answered) await tx.update(operations).set({ state: "failed", failureReason: `outbound_${result}`, settledAt: sql`clock_timestamp()` })
    .where(and(eq(operations.id, cmd.operationId), inArray(operations.state, ["planned", "in_flight"])));
  await d.event("outbound.ended", { attemptId: a.id, legId, result, callStatus: f.callStatus, sipCause: f.sipCause, answered },
    { ...scope, ...(f.causedByObservationId ? { causedByObservationId: f.causedByObservationId } : {}) });
  // Never connected: nobody will join the agent's room, so end it.
  if (!answered) await endAgentSide(d, scope);
  await closeOutbound(d, scope, !answered ? result : a.resultDetail === "answered-without-agent" ? "agent-lost" : "handled", "customer_leg_ended", f.causedByObservationId);
  return true;
}

/**
 * The customer is the only member who ends the room, so the attempt is settled answered even if their own final
 * status never reaches us. A status arriving later changes nothing.
 */
export async function onOutboundRoomEndedAfterAnswer(d: Decision, scope: Scope, causedByObservationId: string): Promise<void> {
  const a = await attemptOf(d.tx, scope.interactionId);
  if (!a?.legId || a.endedAt || !a.answeredAt) return;
  await d.event("outbound.settled_by_room_end", { attemptId: a.id, legId: a.legId }, { ...scope, causedByObservationId });
  await onOutboundLegEnded(d, a.legId, { callStatus: "completed", sipCause: null, answeredTime: null, endedByUs: false, causedByObservationId });
}

/**
 * The customer leg is released at once, and, if nothing was placed, the call is over. Once per call; the sweep's
 * `agent-gone` is the backstop for a leave nobody reported.
 */
export async function onOutboundAgentLeft(d: Decision, scope: Scope, causedByObservationId: string | null): Promise<void> {
  if (!(await ringingOutbound(d, scope.interactionId))) return;
  const [present] = await d.tx.execute(sql`SELECT 1 FROM admissions WHERE interaction_id = ${scope.interactionId} AND role = 'agent' AND state = 'admitted' LIMIT 1`);
  if (present) return;
  const [done] = await d.tx.execute(sql`SELECT 1 FROM call_events WHERE interaction_id = ${scope.interactionId}
    AND type IN ('outbound.agent_gone_before_answer', 'call.ended_by_agent') LIMIT 1`);
  if (done) return;
  const a = await attemptOf(d.tx, scope.interactionId);
  if (!a || a.endedAt) return;
  await d.event("outbound.agent_gone_before_answer", { attemptId: a.id }, { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
  if (!a.legId) return endUnplaced(d, a, "agent-left");
  await releaseExternalLeg(d, scope, a.legId, "agent-left", "customer");
  const [leg] = await d.tx.select().from(legs).where(eq(legs.id, a.legId));
  if (leg?.state === "ended" && leg.endCause === "not-originated") await endUnplaced(d, a, "agent-left");
}

async function agentInRoom(tx: Tx, interactionId: string): Promise<boolean> {
  const [row] = await tx.execute(sql`SELECT 1 FROM admissions x JOIN operations o ON o.id = x.operation_id
    WHERE x.interaction_id = ${interactionId} AND x.role = 'agent' AND x.state = 'admitted' AND o.state = 'effected' LIMIT 1`);
  return !!row;
}

/**
 * An origination not yet sent is cancelled (never-executed), a sent one is terminated, and a leg found only later is
 * ended by the reconciler. Returns true when it handled it.
 */
export async function hangUpBeforeAnswer(d: Decision, scope: Scope): Promise<boolean> {
  const [room] = await d.tx.select().from(mediaSessions).where(and(eq(mediaSessions.interactionId, scope.interactionId),
    eq(mediaSessions.kind, "outbound-prejoin"), eq(mediaSessions.state, "open")));
  if (!room) return false;
  const a = await attemptOf(d.tx, scope.interactionId);
  if (!a || a.endedAt) return true;
  if (!a.legId) { await endUnplaced(d, a, "agent-hung-up"); return true; }
  await releaseExternalLeg(d, scope, a.legId, "agent-hung-up", "customer");
  const [leg] = await d.tx.select().from(legs).where(eq(legs.id, a.legId));
  // Cancelled before it was sent (or refused by the provider): nothing was placed.
  if (leg?.state === "ended" && leg.endCause === "not-originated") await endUnplaced(d, a, "agent-hung-up");
  return true;
}

/** Hold and transfer are refused while an outbound call rings: there is nobody to hold or hand on yet. */
export async function ringingOutbound(d: Decision, interactionId: string): Promise<boolean> {
  const [room] = await d.tx.select({ id: mediaSessions.id }).from(mediaSessions).where(and(eq(mediaSessions.interactionId, interactionId),
    eq(mediaSessions.kind, "outbound-prejoin"), eq(mediaSessions.state, "open")));
  return !!room;
}

/**
 * Never-executed (the fence or a 4xx) ends the attempt; accepted is `placed`; uncertain is `unknown`, counted, and
 * settled only by evidence.
 */
export async function settleOutboundDispatch(owner: EngineLease, commandId: string, fence?: { input: AdmissionInput; verdict: AdmissionVerdict }): Promise<void> {
  await decide(owner, async d => settleDispatch(d, commandId, fence));
}
async function settleDispatch(d: Decision, commandId: string, fence?: { input: AdmissionInput; verdict: AdmissionVerdict }): Promise<void> {
  const { tx } = d;
  const [cmd] = await tx.select().from(commands).where(eq(commands.id, commandId));
  if (!cmd?.attemptId || cmd.desiredEffect.purpose !== "outbound-customer") return;
  const [a] = await tx.select().from(outboundAttempts).where(eq(outboundAttempts.id, cmd.attemptId)).for("update");
  if (!a) return;
  // The fence's refusal is evidence too: its evaluation is recorded even though the fence's own transaction rolled back.
  if (fence) await recordAdmission(tx, { ...fence.input, phase: "fence" }, fence.verdict, { interactionId: a.interactionId, attemptId: a.id });
  const [sub] = await tx.execute<{ knowledge_state: string }>(sql`SELECT knowledge_state FROM command_submissions
    WHERE command_id = ${commandId} ORDER BY pre_send_at LIMIT 1`);
  if ((cmd.state === "failed" || cmd.state === "cancelled") && (!sub || sub.knowledge_state === "never-executed")) {
    if (a.placement === "pending" && !a.endedAt) return endUnplaced(d, a, cmd.failureReason ?? "not-sent");
    return;
  }
  const placement = cmd.state === "accepted" ? "placed" : cmd.state === "uncertain" || cmd.state === "unresolved" ? "unknown" : null;
  if (placement && a.placement !== placement && !(a.placement === "placed" && placement === "unknown")) {
    await tx.update(outboundAttempts).set({ placement, dispatchedAt: sql`COALESCE(dispatched_at, (SELECT min(COALESCE(s.dispatched_at, s.pre_send_at))
      FROM command_submissions s WHERE s.command_id = ${commandId}), clock_timestamp())` })
      .where(eq(outboundAttempts.id, a.id));
    // An uncertain origination resolved after the call closed would change nothing on its log, and the reports would keep
    // it under "unknown placement". The event marks the call for the projector.
    if (a.placement === "unknown") await d.event("outbound.placement_settled", { attemptId: a.id, commandId, from: a.placement, to: placement },
      { tenantId: a.tenantId, clientId: a.clientId, interactionId: a.interactionId });
  }
}

/** Every tick, each item in its own decision (`tickItem`), so one bad row never stops the rest. */
export async function sweepOutbound(owner: EngineLease): Promise<void> {
  const joinedLongEnough = getDriver().outboundJoinsWhileRinging
    ? sql`m.state = 'open' AND NOT EXISTS (SELECT 1 FROM observations l WHERE l.leg_id = a.leg_id AND l.type = 'member.left')
          AND COALESCE(a.dispatched_at, a.dial_committed_at) + (a.ring_seconds + ${ANSWER_BY_STAY_SLACK_SECONDS}) * interval '1 second' <= clock_timestamp()`
    : sql`o.received_at + ${ANSWER_BY_JOIN_SECONDS} * interval '1 second' <= clock_timestamp()`;
  // Only rows with something to do, and only of the last few hours: rows a lost callback left open (or any other row
  // with nothing due) never fill the batch ahead of a new call. Nothing here is due past the live window.
  const open = await db.execute<{ id: string; why: string; command_id: string | null }>(sql`SELECT id, why, command_id FROM (
    SELECT a.id, a.created_at, CASE
        WHEN a.leg_id IS NULL AND a.placement = 'pending' AND a.created_at + ${AGENT_JOIN_LIMIT_SECONDS} * interval '1 second' <= clock_timestamp() THEN 'join-limit'
        WHEN m.kind = 'outbound-prejoin' AND m.state = 'open' AND EXISTS (SELECT 1 FROM admissions x WHERE x.media_session_id = m.id AND x.role = 'agent')
          AND NOT EXISTS (SELECT 1 FROM admissions x WHERE x.media_session_id = m.id AND x.role = 'agent' AND x.state = 'admitted')
          AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = a.interaction_id AND e.type IN ('outbound.agent_gone_before_answer', 'call.ended_by_agent')) THEN 'agent-gone'
        WHEN c.id IS NOT NULL AND c.state <> 'pending' AND c.state <> 'submitted' AND ((a.placement = 'pending' AND (a.ended_at IS NULL
          OR c.state IN ('accepted', 'uncertain', 'unresolved'))) OR (a.placement = 'unknown' AND c.state = 'accepted')) THEN 'dispatch'
        WHEN m.kind = 'outbound-prejoin' AND a.answered_at IS NULL AND EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = a.leg_id
          AND o.type = 'member.joined' AND o.applied_at IS NOT NULL AND ${joinedLongEnough})
          -- Review 3a M1: never after the agent hung up — her hang-up has already ended the customer leg.
          AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = a.interaction_id AND e.type = 'call.ended_by_agent') THEN 'answer-by-join'
        WHEN m.kind = 'outbound-prejoin' AND a.answered_at IS NULL AND a.placement IN ('placed', 'unknown')
          AND COALESCE(a.dispatched_at, a.dial_committed_at) + (a.ring_seconds + ${RING_CLEANUP_SLACK_SECONDS}) * interval '1 second' <= clock_timestamp()
          AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = a.interaction_id AND e.type = 'outbound.ring_cleanup') THEN 'ring-timeout'
      END AS why, c.id AS command_id
    FROM outbound_attempts a
    JOIN media_sessions m ON m.interaction_id = a.interaction_id
    LEFT JOIN commands c ON c.attempt_id = a.id AND c.desired_effect->>'kind' = 'participant.originate'
    WHERE (a.ended_at IS NULL OR (a.placement IN ('pending', 'unknown') AND c.state IN ('accepted', 'uncertain', 'unresolved')))
      AND a.created_at > clock_timestamp() - interval '3 hours'
    ) q WHERE why IS NOT NULL ORDER BY created_at LIMIT 50`);
  for (const row of open) {
    if (!row.why) continue;
    await tickItem(owner, `outbound:${row.why}`, row.id, () => decide(owner, async d => {
      const [a] = await d.tx.select().from(outboundAttempts).where(eq(outboundAttempts.id, row.id)).for("update");
      if (!a) return;
      if (row.why === "dispatch" && row.command_id) return settleDispatch(d, row.command_id);
      if (a.endedAt) return;
      const scope = scopeOf(a);
      if (row.why === "join-limit") {
        if (!a.legId && a.placement === "pending") await endUnplaced(d, a, "agent-not-joined");
      } else if (row.why === "agent-gone") {
        await onOutboundAgentLeft(d, scope, null);
      } else if (row.why === "answer-by-join" && a.legId) {
        await onOutboundAnswered(d, a.legId, "member.joined", null);
      } else if (row.why === "ring-timeout" && a.legId) {
        await d.event("outbound.ring_cleanup", { attemptId: a.id, ringSeconds: a.ringSeconds, slackSeconds: RING_CLEANUP_SLACK_SECONDS }, scope);
        await releaseExternalLeg(d, scope, a.legId, "ring-timeout", "customer");
        await endAgentSide(d, scope);
      }
    }));
  }
}

/** The outbound room ended (`session.ended`) before the answer: anything of ours still ringing in it is ended too. */
export async function onOutboundRoomEnded(d: Decision, scope: Scope, causedByObservationId: string): Promise<void> {
  const a = await attemptOf(d.tx, scope.interactionId);
  if (!a || a.endedAt) return;
  await d.event("outbound.room_ended_before_answer", { attemptId: a.id }, { ...scope, causedByObservationId });
  if (!a.legId) return endUnplaced(d, a, "room-ended");
  await releaseExternalLeg(d, scope, a.legId, "room-ended", "customer");
  const [leg] = await d.tx.select().from(legs).where(eq(legs.id, a.legId));
  if (leg?.state === "ended" && leg.endCause === "not-originated") return endUnplaced(d, a, "room-ended");
  // The room is gone and nobody answered into it: the call is over for the agent. A customer leg we could not
  // prove ended is ended when found (the reconciler's `origination.late_leg_ended`), and its status still becomes
  // the attempt's result (`onOutboundLegEnded`, which amends this outcome).
  await closeOutbound(d, scope, "not-connected", "outbound_room_ended", causedByObservationId);
}

export async function outboundLines(tenantId: string): Promise<{ id: string; label: string | null; e164: string }[]> {
  return db.select({ id: numbers.id, label: numbers.label, e164: numbers.e164 }).from(numbers)
    .where(and(eq(numbers.tenantId, tenantId), eq(numbers.driver, driverConfig().id))).orderBy(numbers.createdAt, numbers.id);
}

export type OutboundState = { interactionId: string; attemptId: string; state: "calling" | "ringing" | "connected" | "ended"; since: string;
  result: string | null; detail: string | null; to: string; endsAt: string | null; maxMinutes: number };
export async function outboundState(agentSessionId: string): Promise<OutboundState | null> {
  const [row] = await db.execute<{ interaction_id: string; id: string; placement: string; result: string | null; result_detail: string | null; to_e164: string;
    created_at: Date; ring_started_at: Date | null; dispatched_at: Date | null; answered_at: Date | null; ended_at: Date | null; max_seconds: number | null }>(sql`
    SELECT a.interaction_id, a.id, a.placement, a.result, a.result_detail, a.to_e164, a.created_at, a.ring_started_at, a.dispatched_at, a.answered_at,
      COALESCE(a.ended_at, i.closed_at) AS ended_at, a.max_seconds
    FROM outbound_attempts a JOIN interactions i ON i.id = a.interaction_id WHERE a.agent_session_id = ${agentSessionId}
      AND COALESCE(a.ended_at, i.closed_at, clock_timestamp()) > clock_timestamp() - interval '60 seconds'
    ORDER BY a.created_at DESC LIMIT 1`);
  if (!row) return null;
  const at = (v: Date | null) => v ? new Date(v).toISOString() : null;
  const limit = row.max_seconds ?? LEGACY_MAX_CALL_SECONDS;
  const state = row.ended_at ? "ended" : row.answered_at ? "connected" : row.ring_started_at || row.placement === "placed" || row.placement === "unknown" ? "ringing" : "calling";
  const since = state === "ended" ? row.ended_at : state === "connected" ? row.answered_at : state === "ringing" ? row.ring_started_at ?? row.dispatched_at ?? row.created_at : row.created_at;
  return { interactionId: row.interaction_id, attemptId: row.id, state, since: at(since)!, result: row.result, detail: row.result_detail, to: row.to_e164,
    endsAt: row.answered_at ? new Date(new Date(row.answered_at).getTime() + limit * 1000).toISOString() : null, maxMinutes: Math.round(limit / 60) };
}

