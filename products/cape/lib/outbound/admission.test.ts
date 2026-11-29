import { describe, expect, it } from "vitest";
import type { CalendarVerdict } from "@/lib/routing/calendar";
import { ADMISSION_PROFILE_VERSION, admitCall, FENNEC_ANSWER_FRESH_SECONDS, type AdmissionFacts, type AdmissionInput } from "./admission";
import type { SalesWindowVerdict } from "./window";

/**
 * Plan 03 §3 "Lawful-call admission", P3's full rules: one pure function, run at the dial decision, again when the
 * agent's join is confirmed and at the executor's fence. Rules in order; the first refusal is the reason given,
 * and every refusal is recorded.
 */
const at = new Date("2026-10-08T10:00:00Z");
const open: CalendarVerdict = { open: true, basis: "weekly", localDate: "2026-10-08", localTime: "12:00:00", calendarId: "cal_x", detail: null };
const closed: CalendarVerdict = { ...open, open: false, basis: "declared-closed", detail: "stocktake" };
const salesOpen: SalesWindowVerdict = { ...open, calendarId: "za-cpa-2011", profile: "za-cpa-2011" };
const salesShut = (basis: SalesWindowVerdict["basis"]): SalesWindowVerdict => ({ ...salesOpen, open: false, basis });
const noBasis = { ownB2b: null, consent: null, existingCustomer: null, registryClearedUntil: null };
/** Review I1: the number rang this client 5 days ago — enough for reply (30 days) and service (90 days). */
const rangUs = (days: number) => ({ lastInbound: { interactionId: "int_in", at: new Date(at.getTime() - days * 86_400_000).toISOString() }, cited: null });
const stranger = { lastInbound: null, cited: null };
const input = (over: Partial<AdmissionInput> = {}): AdmissionInput => ({ phase: "decision", at, tenantId: "tnt_a", clientId: "cli_a",
  purpose: "service", to: "+27821234567", fromNumberId: "num_line", ...over });
/** The limits every client had before review F4 I2 (2 live, 3 with transfers, 100 a day): the rows below still read against them. */
const OLD_LIMITS = { liveCalls: 2, originations: 3, dialsPerDay: 100 };
const facts = (over: Partial<AdmissionFacts> = {}): AdmissionFacts => ({ outboundCountries: ["ZA"], enabledPurposes: ["reply", "service"],
  ownNumbers: ["+14125550123", "+27215550199"], selfDialE164: null, instanceDriver: "telnyx",
  callerId: { numberId: "num_line", clientId: "cli_a", driver: "telnyx" }, suppression: { matched: [], version: 7 }, window: open,
  salesWindow: salesOpen, sales: noBasis, relationship: rangUs(5), requestedTime: null, bounds: { liveOutbound: 0, liveOriginations: 0, recent: 0, limits: OLD_LIMITS }, openCalls: 0, ...over });

describe("admitCall", () => {
  it("admits a service call to an SA mobile from the client's own line, in hours", () => {
    expect(admitCall(input(), facts())).toEqual({ verdict: "admitted", reasons: [], profileVersion: ADMISSION_PROFILE_VERSION, suppressionVersion: 7,
      windowVerdict: { open: true, basis: "weekly", localDate: "2026-10-08", localTime: "12:00:00", calendarId: "cal_x", detail: null },
      evidence: { country: "ZA", relationship: { kind: "inbound-contact", interactionId: "int_in" } } });
  });

  it.each([
    ["1 valid E.164", input({ to: null }), facts(), "invalid_number"],
    ["2 country on the outbound list", input({ to: "+33612345678" }), facts(), "country_not_allowed"],
    ["3 not one of our own numbers", input({ to: "+27215550199" }), facts(), "own_number"],
    // 0081: a premium-rate number never; a special-rate one only where Settings → Calling allows them.
    ["1 never a premium-rate number (SA 090)", input({ to: "+27900123456" }), facts(), "premium_rate"],
    ["1 never a premium-rate number, even with special-rate numbers allowed (UK 09)", input({ to: "+449012345678" }),
      facts({ outboundCountries: ["ZA", "GB"], specialRateNumbers: true }), "premium_rate"],
    ["1 a special-rate number (SA 0860 shared-cost) while they are not allowed", input({ to: "+27860123456" }), facts(), "special_rate"],
    ["4 caller ID: no line", input({ fromNumberId: null }), facts({ callerId: null }), "caller_id_not_ours"],
    ["4 caller ID: another client's line", input(), facts({ callerId: { numberId: "num_line", clientId: "cli_b", driver: "telnyx" } }), "caller_id_not_ours"],
    ["4 caller ID: a line on another driver", input(), facts({ callerId: { numberId: "num_line", clientId: "cli_a", driver: "twilio" } }), "caller_id_not_ours"],
    ["5 suppression", input(), facts({ suppression: { matched: [{ id: "sup_1", version: 7, scope: "tenant" }], version: 7 } }), "suppressed"],
    ["6 the line's business hours (reply/service)", input({ purpose: "reply" }), facts({ window: closed }), "outside_window"],
    ["6 sales: home-country numbers only (ZA by default)", input({ purpose: "sales", to: "+447400123456" }), facts({ outboundCountries: ["ZA", "GB"], enabledPurposes: ["sales"] }), "sales_not_home"],
    ["6 sales: outside the SA marketing hours", input({ purpose: "sales" }), facts({ salesWindow: salesShut("weekly"), enabledPurposes: ["sales"] }), "outside_sales_hours"],
    ["6 sales: a public holiday", input({ purpose: "sales" }), facts({ salesWindow: salesShut("holiday"), enabledPurposes: ["sales"] }), "outside_sales_hours"],
    ["6 sales: the last 5 minutes", input({ purpose: "sales" }), facts({ salesWindow: salesShut("last-minutes"), enabledPurposes: ["sales"] }), "sales_last_minutes"],
    ["6 sales: a year with no holidays loaded", input({ purpose: "sales" }), facts({ salesWindow: salesShut("holidays-unknown"), enabledPurposes: ["sales"] }), "sales_holidays_unknown"],
    ["6 sales is not enabled for this team (before its hours: review M6)", input({ purpose: "sales" }), facts({ salesWindow: salesShut("weekly"),
      sales: { ...noBasis, consent: { id: "cns_1", outcome: "given" } } }), "purpose_not_enabled"],
    ["6 a consent request is enabled for nobody", input({ purpose: "consent-request" }), facts(), "purpose_not_enabled"],
    ["7 no business hours set for the line, any purpose", input({ purpose: "reply" }), facts({ window: null }), "no_line_hours"],
    ["7 sales keeps the line's hours", input({ purpose: "sales" }), facts({ window: closed, enabledPurposes: ["sales"],
      sales: { ...noBasis, consent: { id: "cns_1", outcome: "given" } } }), "outside_window"],
    ["8 reply: no call in from the number in 30 days", input({ purpose: "reply" }), facts({ relationship: rangUs(31) }), "no_recent_contact"],
    ["8 reply: a number that never rang us", input({ purpose: "reply" }), facts({ relationship: stranger }), "no_recent_contact"],
    ["8 service: neither a customer nor a call in within 90 days", input({ purpose: "service" }), facts({ relationship: rangUs(91) }), "not_a_customer"],
    ["7 sales with no basis", input({ purpose: "sales" }), facts({ enabledPurposes: ["sales"] }), "no_consent"],
    ["7 sales to someone who said no", input({ purpose: "sales" }), facts({ enabledPurposes: ["sales"], sales: { ...noBasis, consent: { id: "cns_1", outcome: "refused" } } }), "consent_refused"],
    ["7 sales to an existing customer the registry has not cleared", input({ purpose: "sales" }),
      facts({ enabledPurposes: ["sales"], sales: { ...noBasis, existingCustomer: { id: "cns_2" } } }), "registry_not_cleared"],
    ["8 bounds: two live outbound legs", input(), facts({ bounds: { liveOutbound: 2, liveOriginations: 2, recent: 2, limits: OLD_LIMITS } }), "concurrency"],
    ["8 bounds: three live originations with transfers", input(), facts({ bounds: { liveOutbound: 1, liveOriginations: 3, recent: 3, limits: OLD_LIMITS } }), "concurrency"],
    ["8 bounds: 100 in a rolling day", input(), facts({ bounds: { liveOutbound: 0, liveOriginations: 0, recent: 100, limits: OLD_LIMITS } }), "daily_limit"],
  ] as const)("refuses on rule %s", (_rule, i, f, reason) => {
    const v = admitCall(i, f);
    expect(v.verdict).toBe("refused");
    expect(v.reasons[0]).toBe(reason);
  });

  it("0081: a special-rate number is called where Settings → Calling allows them, and its row says what it was", () => {
    const v = admitCall(input({ to: "+27861123456" }), facts({ specialRateNumbers: true }));
    expect(v).toMatchObject({ verdict: "admitted", reasons: [], evidence: { rateClass: "special" } });
    // An ordinary number's row says nothing about its rate class.
    expect(admitCall(input(), facts()).evidence).not.toHaveProperty("rateClass");
  });

  it("the first refusal wins, and every refusal is recorded in rule order", () => {
    const v = admitCall(input({ to: "+33612345678", purpose: "sales" }), facts({ window: closed, salesWindow: salesShut("weekly"),
      bounds: { liveOutbound: 2, liveOriginations: 2, recent: 100, limits: OLD_LIMITS }, suppression: { matched: [{ id: "sup_1", version: 3, scope: "client" }], version: 9 } }));
    // 0100: the SA sales hours time a call to a South African number only, so a French one is not told them.
    expect(v.reasons).toEqual(["country_not_allowed", "suppressed", "purpose_not_enabled", "outside_window", "sales_not_home", "no_consent",
      "concurrency", "daily_limit"]);
    expect(v.suppressionVersion).toBe(9);
  });

  it("review I1: a tenant with no calendar is never 'always open' for outbound — every purpose is refused", () => {
    for (const purpose of ["reply", "service", "sales"] as const)
      expect(admitCall(input({ purpose }), facts({ window: null, enabledPurposes: ["reply", "service", "sales"],
        sales: { ...noBasis, consent: { id: "cns_1", outcome: "given" } } })).reasons[0]).toBe("no_line_hours");
  });

  it("reply and service read the line's hours; sales reads the line's AND the SA profile (recording the profile's)", () => {
    const sales = facts({ enabledPurposes: ["sales"], sales: { ...noBasis, consent: { id: "cns_1", outcome: "given" } } });
    expect(admitCall(input({ purpose: "sales" }), sales)).toMatchObject({ verdict: "admitted", windowVerdict: salesOpen, evidence: { lineWindow: open } });
    expect(admitCall(input({ purpose: "sales" }), { ...sales, window: closed }).reasons).toEqual(["outside_window"]);
    expect(admitCall(input({ purpose: "sales" }), { ...sales, salesWindow: salesShut("weekly") }).reasons).toEqual(["outside_sales_hours"]);
    expect(admitCall(input({ purpose: "service" }), { ...sales, enabledPurposes: ["service"], salesWindow: salesShut("weekly") }).verdict).toBe("admitted");
  });

  it("review I1: reply needs a call in within 30 days (or the cited call it returns); service a customer or a call in within 90", () => {
    expect(admitCall(input({ purpose: "reply" }), facts({ relationship: rangUs(29) })).verdict).toBe("admitted");
    expect(admitCall(input({ purpose: "reply" }), facts({ relationship: { lastInbound: null, cited: { interactionId: "int_vm", at: new Date(at.getTime() - 86_400_000).toISOString() } } })))
      .toMatchObject({ verdict: "admitted", evidence: { relationship: { kind: "inbound-contact", interactionId: "int_vm" } } });
    // The call a Call back returns counts only while it is recent too.
    expect(admitCall(input({ purpose: "reply" }), facts({ relationship: { lastInbound: null, cited: { interactionId: "int_vm",
      at: new Date(at.getTime() - 31 * 86_400_000).toISOString() } } })).reasons).toEqual(["no_recent_contact"]);
    expect(admitCall(input({ purpose: "service" }), facts({ relationship: rangUs(89) })).verdict).toBe("admitted");
    expect(admitCall(input({ purpose: "service" }), facts({ relationship: stranger, sales: { ...noBasis, existingCustomer: { id: "cns_c" } } })))
      .toMatchObject({ verdict: "admitted", evidence: { relationship: { kind: "existing-customer", consentId: "cns_c" } } });
    // A recorded "no" is about sales: service to that customer is not refused for it.
    expect(admitCall(input({ purpose: "service" }), facts({ sales: { ...noBasis, consent: { id: "cns_n", outcome: "refused" } } })).verdict).toBe("admitted");
  });

  it("sales: consent given admits, and the row names the record", () => {
    const v = admitCall(input({ purpose: "sales" }), facts({ enabledPurposes: ["sales"], team: "agent", sales: { ...noBasis, consent: { id: "cns_1", outcome: "given" } } }));
    expect(v).toMatchObject({ verdict: "admitted", evidence: { country: "ZA", team: "agent", salesBasis: { kind: "consent", consentId: "cns_1" } } });
  });

  it("sales: an existing customer needs the registry's clearance (deny-by-default)", () => {
    const f = facts({ enabledPurposes: ["sales"], sales: { ...noBasis, existingCustomer: { id: "cns_2" }, registryClearedUntil: "2026-11-08T00:00:00.000Z" } });
    expect(admitCall(input({ purpose: "sales" }), f)).toMatchObject({ verdict: "admitted",
      evidence: { salesBasis: { kind: "existing-customer", consentId: "cns_2", registryClearedUntil: "2026-11-08T00:00:00.000Z" } } });
    // A clearance alone is no POPIA basis.
    expect(admitCall(input({ purpose: "sales" }), { ...f, sales: { ...noBasis, registryClearedUntil: "2026-11-08T00:00:00.000Z" } }).reasons).toEqual(["no_consent"]);
  });

  it("D9: the own-B2B setting admits a sales call with no consent evidence — and nothing else about the call changes", () => {
    const own = { ...noBasis, ownB2b: { overrideId: "aov_1", clientId: "cli_a" } };
    expect(admitCall(input({ purpose: "sales" }), facts({ enabledPurposes: ["sales"], sales: own })))
      .toMatchObject({ verdict: "admitted", evidence: { salesBasis: { kind: "own-b2b-sales", overrideId: "aov_1", clientId: "cli_a" } } });
    // SA hours, do not call, the countries list, the team's purposes and a recorded "no" all still refuse.
    expect(admitCall(input({ purpose: "sales" }), facts({ enabledPurposes: ["sales"], sales: own, salesWindow: salesShut("holiday") })).reasons).toEqual(["outside_sales_hours"]);
    expect(admitCall(input({ purpose: "sales" }), facts({ enabledPurposes: ["sales"], sales: own,
      suppression: { matched: [{ id: "sup_1", version: 3, scope: "tenant" }], version: 3 } })).reasons).toEqual(["suppressed"]);
    // Business to business, it goes abroad to a country on the list, in the callee's hours.
    expect(admitCall(input({ purpose: "sales", to: "+447400123456" }), facts({ outboundCountries: ["ZA", "GB"], enabledPurposes: ["sales"], sales: own })))
      .toMatchObject({ verdict: "admitted", evidence: { salesBasis: { kind: "own-b2b-sales" } } });
    expect(admitCall(input({ purpose: "sales", to: "+12025550123" }), facts({ outboundCountries: ["ZA", "GB"], enabledPurposes: ["sales"], sales: own })).reasons)
      .toEqual(["country_not_allowed"]);
    expect(admitCall(input({ purpose: "sales", to: "+12025550123" }), facts({ outboundCountries: ["ZA", "US"], enabledPurposes: ["sales"], sales: own,
      calleeZones: ["America/New_York"] })).reasons).toEqual(["outside_callee_hours"]);
    // Abroad, the callee's day replaces the line's hours; at home, and on any other basis or purpose,
    // the line's hours still apply.
    const nightInNewYork = at, afternoonInNewYork = new Date("2026-10-08T16:30:00Z");
    const us = facts({ outboundCountries: ["ZA", "US"], enabledPurposes: ["sales", "service"], sales: own, window: closed, calleeZones: ["America/New_York"] });
    expect(admitCall(input({ purpose: "sales", to: "+12025550123", at: nightInNewYork }), us).reasons).toEqual(["outside_callee_hours"]);
    expect(admitCall(input({ purpose: "sales", to: "+12025550123", at: afternoonInNewYork }), us))
      .toMatchObject({ verdict: "admitted", evidence: { lineHoursWaived: "own-b2b-abroad", calleeWindow: { open: true } } });
    expect(admitCall(input({ purpose: "sales", to: "+12025550123", at: afternoonInNewYork }),
      { ...us, sales: { ...noBasis, consent: { id: "cns_1", outcome: "given" } } }).reasons).toEqual(["outside_window", "sales_not_home"]);
    expect(admitCall(input({ purpose: "service", to: "+12025550123", at: afternoonInNewYork }), us).reasons).toEqual(["outside_window"]);
    expect(admitCall(input({ purpose: "sales" }), facts({ enabledPurposes: ["sales"], sales: own, window: closed })).reasons).toEqual(["outside_window"]);
    expect(admitCall(input({ purpose: "sales" }), facts({ sales: own })).reasons).toEqual(["purpose_not_enabled"]);
    expect(admitCall(input({ purpose: "sales" }), facts({ enabledPurposes: ["sales"], sales: { ...own, consent: { id: "cns_9", outcome: "refused" } } })).reasons)
      .toEqual(["consent_refused"]);
  });

  it("review M1: sales at a time the callee asked for skips the SA window only inside that callback's slot, on a callback the engine read", () => {
    const base = facts({ enabledPurposes: ["sales"], salesWindow: salesShut("weekly"), sales: { ...noBasis, consent: { id: "cns_1", outcome: "given" } } });
    const asked = input({ purpose: "sales", evidence: { kind: "requested-time", callbackId: "cbk_1" } });
    const slot = (from: number, until: number) => ({ callbackId: "cbk_1", from: new Date(at.getTime() + from).toISOString(), until: new Date(at.getTime() + until).toISOString() });
    expect(admitCall(asked, { ...base, requestedTime: slot(-60_000, 60_000) })).toMatchObject({ verdict: "admitted", evidence: { windowWaived: { kind: "requested-time", callbackId: "cbk_1" } } });
    // No callback read (nothing produces one yet), another callback, or outside its slot: no waiver.
    expect(admitCall(asked, base).reasons).toEqual(["outside_sales_hours"]);
    expect(admitCall(asked, { ...base, requestedTime: { ...slot(-60_000, 60_000), callbackId: "cbk_2" } }).reasons).toEqual(["outside_sales_hours"]);
    expect(admitCall(asked, { ...base, requestedTime: slot(60_000, 120_000) }).reasons).toEqual(["outside_sales_hours"]);
    expect(admitCall(asked, { ...base, requestedTime: slot(-120_000, 0) }).reasons).toEqual(["outside_sales_hours"]);
  });

  it("CAPE_TEST_ONLY_SELF_DIAL_E164 lets that one number past rules 2 and 3, and says so; nothing else", () => {
    const self = facts({ selfDialE164: "+14125550123" });
    expect(admitCall(input({ to: "+14125550123" }), self)).toMatchObject({ verdict: "admitted", evidence: { country: "US", testOnlySelfDial: true } });
    // Rule 4 onwards still apply to it.
    expect(admitCall(input({ to: "+14125550123" }), { ...self, window: closed }).reasons).toEqual(["outside_window"]);
    // Any other number of ours, or abroad, is still refused.
    expect(admitCall(input({ to: "+27215550199" }), self).reasons).toEqual(["own_number"]);
    expect(admitCall(input({ to: "+33612345678" }), self).reasons).toEqual(["country_not_allowed"]);
  });

  it("phase does not change the rules: the fence re-runs exactly what the decision ran", () => {
    expect(admitCall(input({ phase: "fence" }), facts())).toEqual(admitCall(input(), facts()));
  });
});

describe("review fixes (13 Oct 2026, I1/I2): the person's open call and the lead's own hold bind every kind of call", () => {
  it.each(["decision", "fence"] as const)("another call from this client to the number still open refuses a dial-pad call at the %s (R1)", phase => {
    const v = admitCall(input({ phase }), facts({ openCalls: 1 }));
    expect(v).toMatchObject({ verdict: "refused", reasons: ["in_progress"] });
  });

  it("a lead held for a person (CB-24) is refused whatever list it is on, campaign or none — before the open call it is held for", () => {
    const list = { listId: "lst_a", leadId: "led_a", row: 2, basis: null };
    expect(admitCall(input({ list }), facts({ leadHeld: true, openCalls: 1 })).reasons).toEqual(["lead_held", "in_progress"]);
    expect(admitCall(input({ list }), facts({ leadHeld: false })).verdict).toBe("admitted");
  });
});


describe("review F4 C1: a Fennec do-not-call binds every dial (D24) — a linked client's call needs Fennec's answer from the last minute", () => {
  const answered = (secondsAgo: number) => ({ linked: true, answeredAt: new Date(at.getTime() - secondsAgo * 1000).toISOString() });
  it("linked, answered just now: admitted, and the row says when Fennec answered", () => {
    const v = admitCall(input(), facts({ fennec: answered(2) }));
    expect(v.verdict).toBe("admitted");
    expect(v.evidence.fennec).toEqual({ answeredAt: answered(2).answeredAt });
  });
  it.each([
    ["never asked", { linked: true, answeredAt: null }],
    ["asked longer ago than the limit", answered(FENNEC_ANSWER_FRESH_SECONDS + 1)],
  ])("linked, %s: refused fennec_unchecked — whatever the call's source", (_name, fennec) => {
    expect(admitCall(input(), facts({ fennec })).reasons).toEqual(["fennec_unchecked"]);
    expect(admitCall(input({ phase: "fence" }), facts({ fennec })).reasons).toEqual(["fennec_unchecked"]);
  });
  it("Fennec's do-not-call itself is rule 5's (its entry is imported with the answer): suppressed comes first", () => {
    expect(admitCall(input(), facts({ fennec: answered(1), suppression: { matched: [{ id: "sup_f", version: 8, scope: "client" }], version: 8 } })).reasons)
      .toEqual(["suppressed"]);
  });
  it("not linked (or no link on this instance): no Fennec rule", () => {
    expect(admitCall(input(), facts({ fennec: { linked: false, answeredAt: null } })).verdict).toBe("admitted");
    expect(admitCall(input(), facts()).verdict).toBe("admitted");
  });
});

describe("review F4 I2: the bounds are the client's own limits (Settings → Calling), not fixed numbers", () => {
  const limits = { liveCalls: 5, originations: 6, dialsPerDay: 1000 };
  const bounds = (liveOutbound: number, liveOriginations: number, recent: number) => ({ bounds: { liveOutbound, liveOriginations, recent, limits } });
  it("live calls up to the client's limit (by default, the agents signed in); one more with an outside transfer", () => {
    expect(admitCall(input(), facts(bounds(4, 4, 4))).verdict).toBe("admitted");
    expect(admitCall(input(), facts(bounds(5, 5, 5))).reasons).toEqual(["concurrency"]);
    expect(admitCall(input(), facts(bounds(4, 6, 6))).reasons).toEqual(["concurrency"]);
  });
  it("dials a day up to the client's limit", () => {
    expect(admitCall(input(), facts(bounds(0, 0, 999))).verdict).toBe("admitted");
    expect(admitCall(input(), facts(bounds(0, 0, 1000))).reasons).toEqual(["daily_limit"]);
  });
});

describe("review F4 M5: a call abroad is timed in the callee's own day, not only in the line's", () => {
  const gb = input({ to: "+447400123456" });
  const allowGb = { outboundCountries: ["ZA", "GB", "US"] };
  // Thursday: 10:00 UTC is 11:00 in London; 06:00 UTC is 07:00 there (12:00 / 08:00 in SA).
  it("inside the callee's hours (Mon–Fri 08:00–20:00 there): admitted, and the row says the zone and its time", () => {
    const v = admitCall(gb, facts({ ...allowGb, calleeZones: ["Europe/London"] }));
    expect(v.verdict).toBe("admitted");
    expect(v.evidence.calleeWindow).toEqual({ zones: ["Europe/London"], open: true });
  });
  it("before 08:00 where the callee is — though the line is open in SAST: refused outside_callee_hours", () => {
    expect(admitCall({ ...gb, at: new Date("2026-10-08T06:00:00Z") }, facts({ ...allowGb, calleeZones: ["Europe/London"] })).reasons)
      .toEqual(["outside_callee_hours"]);
  });
  it("a country of several zones must be inside the hours in every one of them; a country with no zone Cape knows is refused", () => {
    const us = input({ to: "+12125550123" });
    // 13:00 UTC: 09:00 New York, 06:00 Los Angeles.
    expect(admitCall({ ...us, at: new Date("2026-10-08T13:00:00Z") }, facts({ ...allowGb, calleeZones: ["America/New_York", "America/Los_Angeles"] })).reasons)
      .toEqual(["outside_callee_hours"]);
    // 18:00 UTC: 14:00 New York, 11:00 Los Angeles.
    expect(admitCall({ ...us, at: new Date("2026-10-08T18:00:00Z") }, facts({ ...allowGb, calleeZones: ["America/New_York", "America/Los_Angeles"] })).verdict)
      .toBe("admitted");
    expect(admitCall(gb, facts({ ...allowGb, calleeZones: [] })).reasons).toEqual(["outside_callee_hours"]);
  });
  it("a South African number keeps the line's hours (and sales the SA profile) alone", () => {
    expect(admitCall(input(), facts({ calleeZones: null })).verdict).toBe("admitted");
  });
});

/** 0100: the home country (Settings → Calling) decides where sales calls may go; South Africa's sales hours stay South Africa's. */
describe("admitCall: a home country other than South Africa", () => {
  const consent = { ...noBasis, consent: { id: "cns_1", outcome: "given" as const } };
  const uk = (over: Partial<AdmissionFacts> = {}) => facts({ homeCountry: "GB", outboundCountries: ["GB", "ZA", "FR"], enabledPurposes: ["sales", "service"], sales: consent, ...over });
  // Thursday 10:00 UTC: 11:00 in London.
  const gbSale = input({ purpose: "sales", to: "+447400123456" });

  it("sales calls go to the home country, and are refused abroad (South Africa included)", () => {
    expect(admitCall(gbSale, uk({ calleeZones: ["Europe/London"] }))).toMatchObject({ verdict: "admitted", evidence: { homeCountry: "GB" } });
    expect(admitCall(input({ purpose: "sales", to: "+33612345678" }), uk({ calleeZones: ["Europe/Paris"] })).reasons).toEqual(["sales_not_home"]);
    expect(admitCall(input({ purpose: "sales" }), uk()).reasons).toEqual(["sales_not_home"]);
  });

  it("no South African sales hours on a call to the home country: the line's hours and the callee's own hours decide", () => {
    // The SA profile shut (a SA holiday, its last minutes, no holidays loaded) says nothing about a UK number.
    for (const basis of ["weekly", "holiday", "last-minutes", "holidays-unknown"] as const)
      expect(admitCall(gbSale, uk({ salesWindow: salesShut(basis), calleeZones: ["Europe/London"] })).verdict, basis).toBe("admitted");
    expect(admitCall(gbSale, uk({ window: closed, calleeZones: ["Europe/London"] })).reasons).toEqual(["outside_window"]);
    // 06:00 in London: outside the callee's own hours.
    expect(admitCall({ ...gbSale, at: new Date("2026-10-08T05:00:00Z") }, uk({ calleeZones: ["Europe/London"] })).reasons).toEqual(["outside_callee_hours"]);
  });

  it("a sales call to South Africa from a South African home still keeps the SA hours; a campaign's za-cpa profile times only SA numbers", () => {
    expect(admitCall(input({ purpose: "sales" }), facts({ enabledPurposes: ["sales"], sales: consent, salesWindow: salesShut("holiday") })).reasons).toEqual(["outside_sales_hours"]);
    const campaign = (to: string) => input({ purpose: "service", to, campaign: { campaignId: "cmp_1", leadId: "led_1" } });
    const running = { campaignId: "cmp_1", state: "active", windowProfile: "za-cpa" as const, caps: { lifetime: 9, daily: 9, rolling24h: 9 },
      lead: { state: "previewing", verdict: null, nextEligibleAt: null }, counts: { lifetime: 0, daily: 0, rolling24h: 0, inProgress: 0 }, recentAbandons: 0 };
    expect(admitCall(campaign("+27821234567"), uk({ salesWindow: salesShut("weekly"), campaign: running })).reasons).toEqual(["outside_campaign_hours"]);
    expect(admitCall(campaign("+447400123456"), uk({ salesWindow: salesShut("weekly"), campaign: running, calleeZones: ["Europe/London"] })).verdict).toBe("admitted");
  });
});
