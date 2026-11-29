import type { CalendarVerdict } from "@/lib/routing/calendar";
import { countryOf, rateClassOf } from "./number";
import { calleeLocalOpen, type SalesWindowVerdict } from "./window";

/**
 * The lawful-call admission (plan 03 §3, "the contract every later mode reuses"): one pure function, run at the
 * dial decision, again when the agent's join is confirmed (still the decision phase: the customer leg is committed
 * there) and at the executor's fence just before the request is sent. Each evaluation is one append-only
 * `call_admissions` row (SQL 0029); the originate command's `policyRef` names the decision row.
 *
 * The facts are read under the caller's locks (`lib/engine/outbound.ts` `admissionFacts`); this decides on them
 * alone, so the decision and the fence cannot disagree about a rule — only about the world.
 *
 * Rules, in order. Every refusal is recorded; the first is the reason given (and the words the agent reads,
 * `lib/outbound/rule-words.ts`):
 *  1. `to` is a valid E.164 (the caller passes null when it is not) — and (0081) never a premium-rate number, nor a
 *     special-rate one (shared-cost, universal access, personal…) unless Settings → Calling allows them (`rateClassOf`);
 *  2. its country is on the outbound list (Settings → Calling; default ZA);
 *  3. it is not one of our own numbers — `CAPE_TEST_ONLY_SELF_DIAL_E164` alone lets the harness's number past 2 and 3,
 *     and the row says so (`evidence.testOnlySelfDial`);
 *  4. the caller ID is a number of this client on this instance's driver (ICASA reg 12(1)(f); Telnyx refuses others);
 *  5. it is not suppressed (do not call) at any scope the call is in — and (review F4 C1, D24 for every dial) a client linked
 *     to Fennec has Fennec's answer on the number from the last `FENNEC_ANSWER_FRESH_SECONDS` (`fennec_unchecked`
 *     otherwise): a contact Fennec marks do-not-call is imported as this client's entry with that answer
 *     (`lib/fennec/lookup.ts`), so a dial is refused on what Fennec said a moment ago, never on a day-old cache.
 *     The ask is made just before each dial, outside the decision (the routes, and the power step between leads);
 *     a Fennec that does not answer refuses the dial — fail closed;
 *  6. the purpose is one the dialler's team may make (Settings → Calling; `consent-request` is enabled for nobody —
 *     its scripted call is out of scope). Checked before the hours, so a purpose she may not use says so (review M6);
 *  7. the window. **Every purpose** needs the line's business hours, and a tenant with none set is refused, never
 *     "always open" (review I1). `sales` also needs a number in the tenant's home country (0100, Settings → Calling;
 *     ZA unless an admin picks another: `sales_not_home`), and, to a South African number, the SA marketing hours with
 *     no new call in the last 5 minutes (`lib/outbound/window.ts`, which the line's declared closed days tighten:
 *     review I3). Cape knows no other country's marketing-hours rules: a sales call to a home country other than ZA
 *     has the line's hours and the callee-hours check below.
 *     Codefox's own B2B sales call (D9) to a number abroad is the exception: the callee's own hours replace the line's
 *     (Bastian calling US leads in their working day); A `requested-time` callback waives the SA profile only
 *     inside the slot the callee asked for (M1);
 *     and (review F4 M5) a number abroad must also be inside the SA-equivalent hours in the callee's own zone — every
 *     zone of a country that has several, refused where Cape knows none (`outside_callee_hours`; the harness's
 *     self-dial number and a requested time's slot excepted);
 *  8. the basis (review I1, the orchestrator's ruling) — what the call's label claims must be true:
 *     - `reply` ("Returning a call"): a call in from this number to this client within 30 days — the verified inbound
 *       call it returns (a worklist Call back) named when there is one;
 *     - `service`: an existing customer of this client (the ledger), or a call in within 90 days;
 *     - `sales` (`01` §6.2, POPIA s69, the 2011 CPA regulation 4's "assume blocked unless cleared"):
 *       - a recorded "no" (the latest valid consent record, sticky on its own call — C1) refuses it, always;
 *       - D9 (founder), only where this instance allows it and only for the one client the setting
 *         names (I2): a logged override of the consent evidence rule for the owner's own B2B sales calls; the sales hours and do not call still apply;
 *       - otherwise consent given on an answered, recorded call, or an existing customer whose number the registry
 *         has cleared. The registry list is empty until a registry exists: deny-by-default;
 *     A "no" to sales is about sales: it never refuses reply or service (do not call does, rule 5);
 *  9. the person (8b-1 review fixes) — for **every** outbound call, whatever its source:
 *     - a lead held for a person (an unknown placement, CB-24; an answer with no wrap-up) is refused, whatever list it is
 *       on now — its own hold is read, not its campaign's;
 *     - no other call from this client to this number is still open (R1: no final status, placed within 2 h 05 min — a
 *       campaign's call counts every number of its lead). Decisions for one client and number take turns on an advisory
 *       lock, so the dial always sees an earlier decision's attempt; the join and the fence read it again;
 *     and a campaign's call (plan 03 P7: preview dialling from a campaign's list) — the campaign is active; the lead is
 *     not closed and not resting until later (its next-eligible time, from the retry rules); the caps: the lead's lifetime
 *     attempts (every one of its calls, on this campaign or before it), and every call this client made to the lead's
 *     numbers in the callee's local day and in the last 24 hours (`06` ES-25: placed, unknown and still-pending attempts
 *     count, a never-executed one does not) — counts that EXCLUDE the attempt being evaluated; and no answer that found
 *     no agent on any of those numbers in the last 72 hours (`01` §1.4 item 5, per number for the client, not only per
 *     lead). A campaign's `za-cpa` window profile adds the SA marketing hours to rule 7 for any purpose, on a call to a
 *     South African number (a profile only narrows);
 * 10. bounds (§3 cost guardrails, layer a) — the client's own limits (review F4 I2, Settings → Calling, `lib/outbound/limits.ts`;
 *     defaults confirmed): live outbound legs up to its live-call limit (unset: the agents
 *     signed in), outbound and external legs together up to one more (never fewer than 3: the provider profile's
 *     concurrency is shared), its dials in a rolling 24 h up to its daily limit (default 1,000) — counts that EXCLUDE the
 *     attempt being evaluated.
 */
export const ADMISSION_PROFILE_VERSION = "own-b2b-abroad-2026-11-27";
/** Review I1: how recent a call in must be for "Returning a call", and for "Service" without a customer record. */
export const REPLY_CONTACT_DAYS = 30;
export const SERVICE_CONTACT_DAYS = 90;
/**
 * Review F4 C1: how old Fennec's answer on a number may be when a linked client's call is admitted. Every dial asks just
 * before its decision, so the answer is normally under a second old; the limit only has to cover the decision, the
 * agent's join and the fence (at most `AGENT_JOIN_LIMIT_SECONDS` + `OUTBOUND_DISPATCH_SECONDS`, 20 s, after the dial)
 * and a power step's turn between leads. A do-not-call Fennec records less than this long before a dial can still be
 * missed — the same window any ask-then-act has — and nothing older can.
 */
export const FENNEC_ANSWER_FRESH_SECONDS = 60;

export type Purpose = "reply" | "service" | "sales" | "consent-request";
export const PURPOSES: readonly Purpose[] = ["reply", "service", "sales", "consent-request"];
/** The purposes an admin can give a team (Settings → Calling) and the dial pad offers. */
export const DIAL_PURPOSES = ["reply", "service", "sales"] as const satisfies readonly Purpose[];
export type AdmissionReason = "invalid_number" | "country_not_allowed" | "own_number" | "caller_id_not_ours" | "suppressed"
  // 0081: a premium-rate number (never), a special-rate one (unless Settings → Calling allows them).
  | "premium_rate" | "special_rate"
  | "purpose_not_enabled"
  // 0100: `sales_not_home`, a sales call outside the tenant's home country (until 0100 `sales_not_za`, kept on older rows).
  | "no_line_hours" | "outside_window" | "sales_not_home" | "sales_not_za" | "sales_holidays_unknown" | "outside_sales_hours" | "sales_last_minutes"
  | "no_recent_contact" | "not_a_customer" | "consent_refused" | "no_consent" | "registry_not_cleared"
  // Plan 03 P7: a campaign's own rules, and its window profile's.
  | "outside_campaign_hours" | "campaign_holidays_unknown"
  | "campaign_not_active" | "lead_closed" | "lead_held" | "not_yet_eligible" | "in_progress" | "lifetime_cap" | "daily_cap" | "rolling_cap"
  | "abandon_lockout"
  | "concurrency" | "daily_limit"
  // Review F4 C1: a client linked to Fennec, and no answer from Fennec on the number in the last minute.
  | "fennec_unchecked"
  // Review F4 M5: outside the SA-equivalent hours in the callee's own zone (a number abroad).
  | "outside_callee_hours";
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
  /** Plan 03 P6: a call from a list — the list, the lead and its row, and the list's declared sales basis — kept on the row. */
  list?: { listId: string; leadId: string; row: number; basis: string | null } | null;
  /** Plan 03 P7: a call from a campaign's list — the campaign (the attempt's own, once there is one) and the lead. */
  campaign?: { campaignId: string; leadId: string } | null;
}
export interface AdmissionFacts {
  outboundCountries: readonly string[];
  /** 0100: the tenant's home country (Settings → Calling), the only one sales calls may go to; absent = ZA (Cape's first). */
  homeCountry?: string;
  /** 0081: whether special-rate numbers may be called (Settings → Calling); absent = not. */
  specialRateNumbers?: boolean;
  /** What the dialler's team may make (Settings → Calling), and the team it was read for. */
  enabledPurposes: readonly Purpose[];
  team?: "agent" | "lead";
  /** Every number this instance holds, in E.164. */
  ownNumbers: readonly string[];
  /** `CAPE_TEST_ONLY_SELF_DIAL_E164`, the harness's self-call; null everywhere else. */
  selfDialE164: string | null;
  instanceDriver: string;
  /** The caller ID's `numbers` row, or null when there is none. */
  callerId: { numberId: string; clientId: string; driver: string } | null;
  /** Live suppression entries matching the callee at the call's scopes, and the highest version the read saw. */
  suppression: { matched: ReadonlyArray<{ id: string; version: number; scope: string }>; version: number };
  /** Review F4 C1: whether the call's client is linked to Fennec (its switch on and this instance paired), and when Fennec
   * last answered about this number for it (`contact_matches.fetched_at`). Absent: not linked. */
  fennec?: { linked: boolean; answeredAt: string | null };
  /** The tenant calendar's verdict at `at`; null when the tenant has none — refused for outbound (review I1). */
  window: CalendarVerdict | null;
  /** Review F4 M5: the callee's zones for their own day (`calleeZones`): null for a South African number; [] where Cape knows
   * none. Absent (a caller that times nothing, the list scrub): not checked. */
  calleeZones?: string[] | null;
  /** The SA marketing window at `at` (`lib/outbound/window.ts`), the line's declared closed days included. */
  salesWindow: SalesWindowVerdict;
  /** Review M1: the callback a `requested-time` basis names, as the engine read it, with the slot asked for. Null
   * when there is none — always, until P5's callbacks exist. */
  requestedTime: { callbackId: string; from: string; until: string } | null;
  /** Review I1: this client's relationship with the number — its latest call in (within 90 days), and the inbound
   * call the dial cites (a worklist Call back), verified as this client's and from this number. */
  relationship: { lastInbound: { interactionId: string; at: string } | null; cited: { interactionId: string; at: string } | null };
  /** What a sales call's basis is read from, for this callee and client. */
  sales: {
    /** D9's setting, when it is on, not lapsed, this instance allows it AND it names this call's client; else null. */
    ownB2b: { overrideId: string; clientId: string } | null;
    /** The latest valid consent record for the number (on an answered, recorded call); "refused" when its call
     * holds any "no" — a "no" is sticky on its own call (review C1). `id` is the record that decides. */
    consent: { id: string; outcome: "given" | "refused" } | null;
    /** An existing customer of this client (the ledger): a service call's basis, and with the registry a sales one. */
    existingCustomer: { id: string } | null;
    /** The registry's latest "not blocked" for the number, when it still runs past `at`. */
    registryClearedUntil: string | null;
  };
  /** Counts excluding the attempt under evaluation. `liveOriginations` = outbound + external legs that may be live. `limits`:
   * the client's (review F4 I2), resolved — `liveCalls` is the agents signed in when an admin set none. */
  bounds: { liveOutbound: number; liveOriginations: number; recent: number; limits: { liveCalls: number; originations: number; dialsPerDay: number } };
  /** Rule 9 (review fixes, I1): this client's calls to this number with no final status yet, placed within 2 h 05 min —
   * excluding the attempt under evaluation. Every kind of call. */
  openCalls: number;
  /** Rule 9 (review fixes, I2): a call from a lead whose own row holds it for a person (`blocked`, or verdict `held`). Absent
   * for a call that is not a lead's. */
  leadHeld?: boolean;
  /** Plan 03 P7: the campaign a campaign call names, as the engine read it under lock (`lib/campaigns/facts.ts`); null when it
   * could not be read. Absent for a call that is not a campaign's. Counts EXCLUDE the attempt under evaluation. */
  campaign?: {
    campaignId: string;
    state: string;
    windowProfile: "line-hours" | "za-cpa";
    caps: { lifetime: number; daily: number; rolling24h: number };
    /** The lead: its state, the verdict of its last attempt (`retry` / `close` / `held`) and when it may be called again. */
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
  // Plan 03 P2: the basis the caller gave (a call back's `inbound-contact`), kept with every evaluation.
  if (input.evidence) evidence.basis = input.evidence;
  if (input.list) evidence.list = input.list;
  if (facts.team) evidence.team = facts.team;
  const selfDial = !!to && facts.selfDialE164 === to;
  if (selfDial) evidence.testOnlySelfDial = true;
  // 1–3: the number itself.
  if (!to || !country) reasons.push("invalid_number");
  else if (!selfDial) {
    if (!facts.outboundCountries.includes(country)) reasons.push("country_not_allowed");
    const rateClass = rateClassOf(to);
    if (rateClass !== "ordinary") evidence.rateClass = rateClass;
    if (rateClass === "premium") reasons.push("premium_rate");
    else if (rateClass === "special" && !facts.specialRateNumbers) reasons.push("special_rate");
    if (facts.ownNumbers.includes(to)) reasons.push("own_number");
  }
  // 4: the caller ID.
  const line = facts.callerId;
  if (!input.fromNumberId || !line || line.numberId !== input.fromNumberId || line.clientId !== input.clientId || line.driver !== facts.instanceDriver)
    reasons.push("caller_id_not_ours");
  // 5: do not call.
  if (facts.suppression.matched.length) reasons.push("suppressed");
  if (facts.fennec?.linked) {
    const { answeredAt } = facts.fennec;
    evidence.fennec = { answeredAt };
    if (!answeredAt || input.at.getTime() - Date.parse(answeredAt) > FENNEC_ANSWER_FRESH_SECONDS * 1000) reasons.push("fennec_unchecked");
  }
  // 6: the purpose (before its hours: an agent who may not make the call is told that, not when she could).
  if (!facts.enabledPurposes.includes(input.purpose)) reasons.push("purpose_not_enabled");
  // 7: the window — the line's hours for every purpose; sales also the SA profile.
  let windowVerdict: AdmissionVerdict["windowVerdict"] = facts.window;
  // An own-B2B sales call abroad is timed by the callee's own day (the check below), not
  // by the line's hours, which are the centre's day at home: 18:00 in Johannesburg is 11:00 in New York.
  const ownB2bAbroad = input.purpose === "sales" && !!facts.sales.ownB2b && !!country && country !== (facts.homeCountry ?? "ZA")
    && !!facts.calleeZones && !selfDial;
  if (!facts.window) reasons.push("no_line_hours");
  else if (!facts.window.open && ownB2bAbroad) evidence.lineHoursWaived = "own-b2b-abroad";
  else if (!facts.window.open) reasons.push("outside_window");
  // The SA marketing hours are South Africa's law: they time a call to a South African number (or one Cape can't place).
  const saHours = !country || country === "ZA";
  // Plan 03 P7: a campaign's `za-cpa` profile puts the SA marketing hours on a call of any purpose (a sales call has them already).
  if (input.purpose !== "sales" && input.campaign && facts.campaign?.windowProfile === "za-cpa" && saHours) {
    evidence.lineWindow = facts.window;
    windowVerdict = facts.salesWindow;
    if (!facts.salesWindow.open) reasons.push(facts.salesWindow.basis === "holidays-unknown" ? "campaign_holidays_unknown" : "outside_campaign_hours");
  }
  if (input.purpose === "sales") {
    evidence.lineWindow = facts.window;
    // 0100: sales go to the home country only. The self-dial test number is a US number: no exemption, sales is never self-dialled.
    // Codefox's own B2B sales calls (D9, Codefox's own Cape only) are business to business,
    // so they go to any country on Settings → Calling's list; the callee's own hours (below) still apply.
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
  // Review F4 M5: after the sales rules, so a sales call abroad is told it is sales_not_home first.
  if (facts.calleeZones && !selfDial) {
    const asked = input.evidence?.kind === "requested-time" ? input.evidence : null, slot = facts.requestedTime;
    const waived = !!asked && !!slot && slot.callbackId === asked.callbackId && Date.parse(slot.from) <= input.at.getTime() && input.at.getTime() < Date.parse(slot.until);
    const open = calleeLocalOpen(input.at, facts.calleeZones);
    evidence.calleeWindow = { zones: facts.calleeZones, open, ...(waived && !open ? { waived: "requested-time" } : {}) };
    if (!open && !waived) reasons.push("outside_callee_hours");
  }
  // 8: the basis — what the call's label claims must be so.
  const { lastInbound, cited } = facts.relationship;
  const recent = (call: { at: string } | null, days: number) => !!call && input.at.getTime() - Date.parse(call.at) <= days * 86_400_000;
  const within = (days: number) => recent(lastInbound, days);
  const customer = facts.sales.existingCustomer;
  if (input.purpose === "reply") {
    if (cited && recent(cited, REPLY_CONTACT_DAYS)) evidence.relationship = { kind: "inbound-contact", interactionId: cited.interactionId };
    else if (within(REPLY_CONTACT_DAYS)) evidence.relationship = { kind: "inbound-contact", interactionId: lastInbound!.interactionId };
    else reasons.push("no_recent_contact");
  } else if (input.purpose === "service") {
    if (customer) evidence.relationship = { kind: "existing-customer", consentId: customer.id };
    else if (within(SERVICE_CONTACT_DAYS)) evidence.relationship = { kind: "inbound-contact", interactionId: lastInbound!.interactionId };
    else reasons.push("not_a_customer");
  } else if (input.purpose === "sales") {
    const { ownB2b, consent, registryClearedUntil } = facts.sales;
    if (consent?.outcome === "refused") { reasons.push("consent_refused"); evidence.consentRefused = consent.id; }
    else if (ownB2b) evidence.salesBasis = { kind: "own-b2b-sales", overrideId: ownB2b.overrideId, clientId: ownB2b.clientId };
    else if (consent?.outcome === "given") evidence.salesBasis = { kind: "consent", consentId: consent.id };
    else if (customer && registryClearedUntil) evidence.salesBasis = { kind: "existing-customer", consentId: customer.id, registryClearedUntil };
    else if (customer) { reasons.push("registry_not_cleared"); evidence.existingCustomer = customer.id; }
    else reasons.push("no_consent");
  }
  // 9: the person — the lead's own hold and another open call, for every kind of call; then a campaign's own rules.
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
  // 10: bounds.
  const { limits } = facts.bounds;
  const over = reasons.length;
  if (facts.bounds.liveOutbound >= limits.liveCalls || facts.bounds.liveOriginations >= limits.originations) reasons.push("concurrency");
  if (facts.bounds.recent >= limits.dialsPerDay) reasons.push("daily_limit");
  if (reasons.length > over) evidence.limits = limits; // the limits that refused it, as they were
  return { verdict: reasons.length ? "refused" : "admitted", reasons, profileVersion: ADMISSION_PROFILE_VERSION,
    suppressionVersion: facts.suppression.version, windowVerdict, evidence };
}
