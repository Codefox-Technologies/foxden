import type { CalendarVerdict } from "@/lib/routing/calendar";
import { countryOf, rateClassOf } from "./number";
import { calleeLocalOpen, type SalesWindowVerdict } from "./window";

/**
 * The lawful-call admission: one pure function, run at the dial, at the agent's join and at the executor's fence.
 * Every refusal is recorded, and the first is the reason given, so the order of the rules matters. Counts EXCLUDE the
 * attempt being evaluated.
 * - A number no dial has a fresh Fennec answer for is refused (`fennec_unchecked`): fail closed.
 * - The team's purposes come before the hours, so a purpose she may not use says so.
 * - A tenant with no business hours is refused, never "always open".
 * - A recorded "no" refuses sales always; sales needs consent on a recorded call, or a customer the registry has
 * cleared (none until a registry exists). A "no" to sales never refuses reply or service.
 * - A held person, or another call to them still open, refuses every outbound call whatever its source.
 * - With `facts.anyNumber` on, a manual call that is not sales skips the purpose, the hours and the basis only. Do
 * not call and every limit still apply. Sales calls, call lists and campaigns keep every rule.
 */
export const ADMISSION_PROFILE_VERSION = "any-number-2026-12-02";
export const REPLY_CONTACT_DAYS = 30;
export const SERVICE_CONTACT_DAYS = 90;
/**
 * Every dial asks Fennec just before its decision; this only has to cover the decision, the agent's join, the fence
 * and a power step's turn between leads.
 */
export const FENNEC_ANSWER_FRESH_SECONDS = 60;

export type Purpose = "reply" | "service" | "sales" | "consent-request";
export const DIAL_PURPOSES = ["reply", "service", "sales"] as const satisfies readonly Purpose[];
export type AdmissionReason = "invalid_number" | "country_not_allowed" | "own_number" | "caller_id_not_ours" | "suppressed"
  | "premium_rate" | "special_rate"
  | "purpose_not_enabled"
  // `sales_not_za` stays on older rows.
  | "no_line_hours" | "outside_window" | "sales_not_home" | "sales_not_za" | "sales_holidays_unknown" | "outside_sales_hours" | "sales_last_minutes"
  | "no_recent_contact" | "not_a_customer" | "consent_refused" | "no_consent" | "registry_not_cleared"
  | "outside_campaign_hours" | "campaign_holidays_unknown"
  | "campaign_not_active" | "lead_closed" | "lead_held" | "not_yet_eligible" | "in_progress" | "lifetime_cap" | "daily_cap" | "rolling_cap"
  | "abandon_lockout"
  | "concurrency" | "daily_limit"
  | "fennec_unchecked"
  | "outside_callee_hours"
  // 0107: a lead Growth's outreach fed, and no answer from Growth on the person in the last minute, or Growth stopped them.
  | "growth_unchecked" | "growth_stopped"
  ;
export type AdmissionEvidence = { kind: "inbound-contact"; interactionId: string } | { kind: "consent"; consentId: string }
  | { kind: "existing-customer"; ref: string } | { kind: "requested-time"; callbackId: string };

export interface AdmissionInput {
  phase: "decision" | "fence";
  /** The database clock, sampled in the caller's transaction. */
  at: Date;
  tenantId: string; clientId: string;
  purpose: Purpose;
  /** The callee, normalised; null when what was asked is not a number. */
  to: string | null;
  fromNumberId: string | null;
  campaignId?: string | null;
  evidence?: AdmissionEvidence | null;
  list?: { listId: string; leadId: string; row: number; basis: string | null } | null;
  campaign?: { campaignId: string; leadId: string } | null;
  /** A call a person chose to make, one number at a time: every source but a call list's (`attemptManual`). */
  manual?: boolean;
}
export interface AdmissionFacts {
  outboundCountries: readonly string[];
  /** The tenant's home country (Settings → Calling), the only one sales calls may go to; absent = ZA (Cape's first). */
  homeCountry?: string;
  /** Whether special-rate numbers may be called (Settings → Calling); absent = not. */
  specialRateNumbers?: boolean;
  enabledPurposes: readonly Purpose[];
  team?: "agent" | "lead";
  /** Settings → Calling rules' "Agents can call any number" (on by default); absent = off, the strict rules. */
  anyNumber?: boolean;
  ownNumbers: readonly string[];
  /** `CAPE_TEST_ONLY_SELF_DIAL_E164`, the harness's self-call; null everywhere else. */
  selfDialE164: string | null;
  instanceDriver: string;
  /** The caller ID's `numbers` row, or null when there is none. */
  callerId: { numberId: string; clientId: string; driver: string } | null;
  /** Live suppression entries matching the callee at the call's scopes, and the highest version the read saw. */
  suppression: { matched: ReadonlyArray<{ id: string; version: number; scope: string }>; version: number };
  /**
   * Whether the call's client is linked to Fennec (its switch on and this instance paired), and when Fennec last
   * answered about this number for it (`contact_matches.fetched_at`). Absent: not linked.
   */
  fennec?: { linked: boolean; answeredAt: string | null };
  growth?: { active: boolean | null; answeredAt: string | null };
  /** The tenant calendar's verdict at `at`; null when the tenant has none: refused for outbound. */
  window: CalendarVerdict | null;
  /**
   * The callee's zones for their own day (`calleeZones`): null for a South African number; [] where Cape knows none.
   * Absent (a caller that times nothing, the list scrub): not checked.
   */
  calleeZones?: string[] | null;
  /** The SA marketing window at `at` (`lib/outbound/window.ts`), the line's declared closed days included. */
  salesWindow: SalesWindowVerdict;
  /** Null when there is none. */
  requestedTime: { callbackId: string; from: string; until: string } | null;
  /**
   * This client's relationship with the number: its latest call in (within 90 days), and the inbound call the dial
   * cites (a worklist Call back), verified as this client's and from this number.
   */
  relationship: { lastInbound: { interactionId: string; at: string } | null; cited: { interactionId: string; at: string } | null };
  sales: {
    /** The own-B2B setting, when it is on, not lapsed, allowed by this instance AND names this call's client; else null. */
    ownB2b: { overrideId: string; clientId: string } | null;
    /**
     * The latest valid consent record for the number (on an answered, recorded call); "refused" when its call holds any
     * "no": a "no" is sticky on its own call. `id` is the record that decides.
     */
    consent: { id: string; outcome: "given" | "refused" } | null;
    /** An existing customer of this client (the ledger): a service call's basis, and with the registry a sales one. */
    existingCustomer: { id: string } | null;
    /** The registry's latest "not blocked" for the number, when it still runs past `at`. */
    registryClearedUntil: string | null;
  };
  /**
   * Counts excluding the attempt under evaluation. `liveOriginations` = outbound + external legs that may be live.
   * `limits`: the client's, resolved: `liveCalls` is the agents signed in when an admin set none.
   */
  bounds: { liveOutbound: number; liveOriginations: number; recent: number; limits: { liveCalls: number; originations: number; dialsPerDay: number } };
  /**
   * Rule 9: this client's calls to this number with no final status yet, placed within 2 h 05 min: excluding the
   * attempt under evaluation. Every kind of call.
   */
  openCalls: number;
  /**
   * Rule 9: a call from a lead whose own row holds it for a person (`blocked`, or verdict `held`). Absent for a call
   * that is not a lead's.
   */
  leadHeld?: boolean;
  /**
   * The campaign a campaign call names, as the engine read it under lock (`lib/campaigns/facts.ts`); null when it could
   * not be read. Absent for a call that is not a campaign's. Counts EXCLUDE the attempt under evaluation.
   */
  campaign?: {
    campaignId: string;
    state: string;
    windowProfile: "line-hours" | "za-cpa";
    caps: { lifetime: number; daily: number; rolling24h: number };
    lead: { state: string; verdict: string | null; nextEligibleAt: string | null } | null;
    /** `lifetime`: the lead's counted attempts; `daily` / `rolling24h`: the client's counted calls to the lead's numbers in the
     * callee's local day and the last 24 hours; `inProgress`: those still open (no final status yet). */
    counts: { lifetime: number; daily: number; rolling24h: number; inProgress: number };
    /** Answers that found no agent on any of the lead's numbers, from this client, in the last 72 hours (any lead, any source). */
    recentAbandons: number;
  } | null;
}
export interface AdmissionVerdict {
  verdict: "admitted" | "refused";
  reasons: AdmissionReason[];
  profileVersion: string;
  suppressionVersion: number;
  windowVerdict: CalendarVerdict | SalesWindowVerdict | null;
  evidence: Record<string, unknown>;
}

export function admitCall(input: AdmissionInput, facts: AdmissionFacts): AdmissionVerdict {
  const reasons: AdmissionReason[] = [];
  const evidence: Record<string, unknown> = {};
  const to = input.to;
  const country = to ? countryOf(to) : null;
  if (to) evidence.country = country;
  if (input.evidence) evidence.basis = input.evidence;
  if (input.list) evidence.list = input.list;
  if (facts.team) evidence.team = facts.team;
  // A manual call that is not sales, while agents can call any number: no reason, hours or relationship to prove.
  const anyNumber = !!input.manual && !!facts.anyNumber && (input.purpose === "reply" || input.purpose === "service");
  if (anyNumber) evidence.anyNumber = true;
  const selfDial = !!to && facts.selfDialE164 === to;
  if (selfDial) evidence.testOnlySelfDial = true;
  if (!to || !country) reasons.push("invalid_number");
  else if (!selfDial) {
    if (!facts.outboundCountries.includes(country)) reasons.push("country_not_allowed");
    const rateClass = rateClassOf(to);
    if (rateClass !== "ordinary") evidence.rateClass = rateClass;
    if (rateClass === "premium") reasons.push("premium_rate");
    else if (rateClass === "special" && !facts.specialRateNumbers) reasons.push("special_rate");
    if (facts.ownNumbers.includes(to)) reasons.push("own_number");
  }
  const line = facts.callerId;
  if (!input.fromNumberId || !line || line.numberId !== input.fromNumberId || line.clientId !== input.clientId || line.driver !== facts.instanceDriver)
    reasons.push("caller_id_not_ours");
  if (facts.suppression.matched.length) reasons.push("suppressed");
  if (facts.fennec?.linked) {
    const { answeredAt } = facts.fennec;
    evidence.fennec = { answeredAt };
    if (!answeredAt || input.at.getTime() - Date.parse(answeredAt) > FENNEC_ANSWER_FRESH_SECONDS * 1000) reasons.push("fennec_unchecked");
  }
  // 0107: a Growth row is called only while Growth said in the last minute that the person is still in (fail closed).
  if (facts.growth) {
    const { active, answeredAt } = facts.growth;
    evidence.growth = { active, answeredAt };
    if (!answeredAt || input.at.getTime() - Date.parse(answeredAt) > FENNEC_ANSWER_FRESH_SECONDS * 1000) reasons.push("growth_unchecked");
    else if (!active) reasons.push("growth_stopped");
  }
  // 6: the purpose (before its hours: an agent who may not make the call is told that, not when she could).
  if (!anyNumber && !facts.enabledPurposes.includes(input.purpose)) reasons.push("purpose_not_enabled");
  let windowVerdict: AdmissionVerdict["windowVerdict"] = facts.window;
  // Timed by the callee's own day (the check below), not by the line's hours, which are the centre's day at home.
  const ownB2bAbroad = input.purpose === "sales" && !!facts.sales.ownB2b && !!country && country !== (facts.homeCountry ?? "ZA")
    && !!facts.calleeZones && !selfDial;
  if (anyNumber) { /* inbound opening hours say when callers reach the team, not when an agent may call someone */ }
  else if (!facts.window) reasons.push("no_line_hours");
  else if (!facts.window.open && ownB2bAbroad) evidence.lineHoursWaived = "own-b2b-abroad";
  else if (!facts.window.open) reasons.push("outside_window");
  // The SA marketing hours are South Africa's law: they time a call to a South African number (or one Cape can't place).
  const saHours = !country || country === "ZA";
  // A campaign's `za-cpa` profile puts the SA marketing hours on a call of any purpose (a sales call has them already).
  if (input.purpose !== "sales" && input.campaign && facts.campaign?.windowProfile === "za-cpa" && saHours) {
    evidence.lineWindow = facts.window;
    windowVerdict = facts.salesWindow;
    if (!facts.salesWindow.open) reasons.push(facts.salesWindow.basis === "holidays-unknown" ? "campaign_holidays_unknown" : "outside_campaign_hours");
  }
  if (input.purpose === "sales") {
    evidence.lineWindow = facts.window;
    // The self-dial test number has no exemption: sales is never self-dialled. The owner's own B2B sales calls go to any
    // country on the list, and the callee's own hours still apply.
    const home = facts.homeCountry ?? "ZA";
    if (home !== "ZA") evidence.homeCountry = home;
    if (country && country !== home && !facts.sales.ownB2b) reasons.push("sales_not_home");
    const asked = input.evidence?.kind === "requested-time" ? input.evidence : null;
    const slot = facts.requestedTime;
    if (!saHours) {
      // No country-specific marketing hours outside South Africa: the line's hours (above) and the callee's own (below).
    } else if (asked && slot && slot.callbackId === asked.callbackId && Date.parse(slot.from) <= input.at.getTime() && input.at.getTime() < Date.parse(slot.until)) {
      evidence.windowWaived = { kind: "requested-time", callbackId: slot.callbackId, from: slot.from, until: slot.until };
    } else {
      windowVerdict = facts.salesWindow;
      if (!facts.salesWindow.open) reasons.push(facts.salesWindow.basis === "holidays-unknown" ? "sales_holidays_unknown"
        : facts.salesWindow.basis === "last-minutes" ? "sales_last_minutes" : "outside_sales_hours");
    }
  }
  // After the sales rules, so a sales call abroad is told it is sales_not_home first. A call a person chose to make is
  // not timed by the callee's clock while "Agents can call any number" is on: a country with several zones would refuse
  // it wrongly.
  if (facts.calleeZones && !selfDial && !(input.manual && facts.anyNumber)) {
    const asked = input.evidence?.kind === "requested-time" ? input.evidence : null, slot = facts.requestedTime;
    const waived = !!asked && !!slot && slot.callbackId === asked.callbackId && Date.parse(slot.from) <= input.at.getTime() && input.at.getTime() < Date.parse(slot.until);
    const open = calleeLocalOpen(input.at, facts.calleeZones);
    evidence.calleeWindow = { zones: facts.calleeZones, open, ...(waived && !open ? { waived: "requested-time" } : {}) };
    if (!open && !waived) reasons.push("outside_callee_hours");
  }
  const { lastInbound, cited } = facts.relationship;
  const recent = (call: { at: string } | null, days: number) => !!call && input.at.getTime() - Date.parse(call.at) <= days * 86_400_000;
  const within = (days: number) => recent(lastInbound, days);
  const customer = facts.sales.existingCustomer;
  if (input.purpose === "reply") {
    if (cited && recent(cited, REPLY_CONTACT_DAYS)) evidence.relationship = { kind: "inbound-contact", interactionId: cited.interactionId };
    else if (within(REPLY_CONTACT_DAYS)) evidence.relationship = { kind: "inbound-contact", interactionId: lastInbound!.interactionId };
    else if (!anyNumber) reasons.push("no_recent_contact");
  } else if (input.purpose === "service") {
    if (customer) evidence.relationship = { kind: "existing-customer", consentId: customer.id };
    else if (within(SERVICE_CONTACT_DAYS)) evidence.relationship = { kind: "inbound-contact", interactionId: lastInbound!.interactionId };
    else if (!anyNumber) reasons.push("not_a_customer");
  } else if (input.purpose === "sales") {
    const { ownB2b, consent, registryClearedUntil } = facts.sales;
    if (consent?.outcome === "refused") { reasons.push("consent_refused"); evidence.consentRefused = consent.id; }
    else if (ownB2b) evidence.salesBasis = { kind: "own-b2b-sales", overrideId: ownB2b.overrideId, clientId: ownB2b.clientId };
    else if (consent?.outcome === "given") evidence.salesBasis = { kind: "consent", consentId: consent.id };
    else if (customer && registryClearedUntil) evidence.salesBasis = { kind: "existing-customer", consentId: customer.id, registryClearedUntil };
    else if (customer) { reasons.push("registry_not_cleared"); evidence.existingCustomer = customer.id; }
    else reasons.push("no_consent");
  }
  if (facts.leadHeld) reasons.push("lead_held");
  const c = input.campaign ? facts.campaign ?? null : null;
  const running = !!c && c.state === "active";
  if (input.campaign) {
    evidence.campaign = c ? { campaignId: c.campaignId, windowProfile: c.windowProfile, caps: c.caps, counts: c.counts } : { campaignId: input.campaign.campaignId };
    if (!running) reasons.push("campaign_not_active");
    else {
      const lead = c!.lead;
      if (!lead || lead.state === "done" || lead.verdict === "close") reasons.push("lead_closed");
      else if (lead.state === "blocked" || lead.verdict === "held") { if (!reasons.includes("lead_held")) reasons.push("lead_held"); }
      else if (lead.nextEligibleAt && Date.parse(lead.nextEligibleAt) > input.at.getTime()) reasons.push("not_yet_eligible");
    }
  }
  if (facts.openCalls > 0 || (c?.counts.inProgress ?? 0) > 0) reasons.push("in_progress");
  if (running) {
    if (c!.counts.lifetime >= c!.caps.lifetime) reasons.push("lifetime_cap");
    if (c!.counts.daily >= c!.caps.daily) reasons.push("daily_cap");
    if (c!.counts.rolling24h >= c!.caps.rolling24h) reasons.push("rolling_cap");
    if (c!.recentAbandons > 0) reasons.push("abandon_lockout");
  }
  const { limits } = facts.bounds;
  const over = reasons.length;
  if (facts.bounds.liveOutbound >= limits.liveCalls || facts.bounds.liveOriginations >= limits.originations) reasons.push("concurrency");
  if (facts.bounds.recent >= limits.dialsPerDay) reasons.push("daily_limit");
  if (reasons.length > over) evidence.limits = limits;
  return { verdict: reasons.length ? "refused" : "admitted", reasons, profileVersion: ADMISSION_PROFILE_VERSION,
    suppressionVersion: facts.suppression.version, windowVerdict, evidence };
}
