import { describe, expect, it } from "vitest";
import type { CalendarVerdict } from "@/lib/routing/calendar";
import { admitCall, type AdmissionFacts, type AdmissionInput } from "@/lib/outbound/admission";
import type { SalesWindowVerdict } from "@/lib/outbound/window";

/**
 * Plan 03 P7, red first: a campaign call's own rules in the lawful-call admission — evaluated at the dial, at the agent's
 * join and at the executor's fence like every other rule, so the campaign's caps, its window profile and the lead's
 * next-eligible time hold at the moment of dialling (R3), not only when a retry is planned.
 */
const at = new Date("2026-10-14T08:00:00Z");
const open: CalendarVerdict = { open: true, basis: "weekly", localDate: "2026-10-14", localTime: "10:00:00", calendarId: "cal_x", detail: null };
const salesOpen: SalesWindowVerdict = { ...open, calendarId: "za-cpa-2011", profile: "za-cpa-2011" };
const salesShut = (basis: SalesWindowVerdict["basis"]): SalesWindowVerdict => ({ ...salesOpen, open: false, basis });
type Campaign = NonNullable<AdmissionFacts["campaign"]>;
const campaign = (over: Partial<Campaign> = {}): Campaign => ({ campaignId: "cmp_a", state: "active", windowProfile: "line-hours",
  caps: { lifetime: 6, daily: 2, rolling24h: 2 }, lead: { state: "previewing", verdict: null, nextEligibleAt: null },
  counts: { lifetime: 0, daily: 0, rolling24h: 0, inProgress: 0 }, recentAbandons: 0, ...over });
const input = (over: Partial<AdmissionInput> = {}): AdmissionInput => ({ phase: "decision", at, tenantId: "tnt_a", clientId: "cli_a", purpose: "service",
  to: "+27821234567", fromNumberId: "num_line", campaign: { campaignId: "cmp_a", leadId: "led_a" }, ...over });
const facts = (over: Partial<AdmissionFacts> = {}): AdmissionFacts => ({ outboundCountries: ["ZA"], enabledPurposes: ["reply", "service", "sales"],
  ownNumbers: [], selfDialE164: null, instanceDriver: "telnyx", callerId: { numberId: "num_line", clientId: "cli_a", driver: "telnyx" },
  suppression: { matched: [], version: 1 }, window: open, salesWindow: salesOpen,
  sales: { ownB2b: { overrideId: "aov_1", clientId: "cli_a" }, consent: null, existingCustomer: { id: "cns_c" }, registryClearedUntil: null },
  relationship: { lastInbound: null, cited: null }, requestedTime: null, bounds: { liveOutbound: 0, liveOriginations: 0, recent: 0, limits: { liveCalls: 2, originations: 3, dialsPerDay: 100 } }, openCalls: 0,
  campaign: campaign(), ...over });

describe("a campaign call in the admission", () => {
  it("admits, and the row says which campaign and what it counted against which caps", () => {
    const v = admitCall(input(), facts({ campaign: campaign({ counts: { lifetime: 2, daily: 1, rolling24h: 1, inProgress: 0 } }) }));
    expect(v).toMatchObject({ verdict: "admitted", reasons: [] });
    expect(v.evidence.campaign).toEqual({ campaignId: "cmp_a", windowProfile: "line-hours", caps: { lifetime: 6, daily: 2, rolling24h: 2 },
      counts: { lifetime: 2, daily: 1, rolling24h: 1, inProgress: 0 } });
  });

  it.each<[string, Partial<Campaign> | null, string]>([
    ["a paused campaign", { state: "paused" }, "campaign_not_active"],
    ["a draft campaign", { state: "draft" }, "campaign_not_active"],
    ["an archived campaign", { state: "archived" }, "campaign_not_active"],
    ["a campaign the engine could not read", null, "campaign_not_active"],
    ["a closed lead", { lead: { state: "done", verdict: "close", nextEligibleAt: null } }, "lead_closed"],
    ["a lead whose last call closed it (still held by her)", { lead: { state: "previewing", verdict: "close", nextEligibleAt: null } }, "lead_closed"],
    ["a lead held for a person (an unknown placement)", { lead: { state: "previewing", verdict: "held", nextEligibleAt: null } }, "lead_held"],
    ["a blocked lead", { lead: { state: "blocked", verdict: "held", nextEligibleAt: null } }, "lead_held"],
    ["a lead resting until later (Try again before the retry time)", { lead: { state: "previewing", verdict: "retry", nextEligibleAt: "2026-10-14T08:15:00.000Z" } },
      "not_yet_eligible"],
    ["another call to the same person still open", { counts: { lifetime: 1, daily: 1, rolling24h: 1, inProgress: 1 } }, "in_progress"],
    ["the lifetime cap", { counts: { lifetime: 6, daily: 0, rolling24h: 0, inProgress: 0 } }, "lifetime_cap"],
    ["the daily cap", { counts: { lifetime: 2, daily: 2, rolling24h: 0, inProgress: 0 } }, "daily_cap"],
    ["the rolling 24-hour cap", { counts: { lifetime: 2, daily: 0, rolling24h: 2, inProgress: 0 } }, "rolling_cap"],
    // Review fixes (M5): an answer that found no agent, on any of the person's numbers, from any lead, in the last 72 h.
    ["an abandoned answer to the person in the last 72 hours", { recentAbandons: 1 }, "abandon_lockout"],
  ])("refuses %s", (_name, over, reason) => {
    const v = admitCall(input(), facts({ campaign: over === null ? null : campaign(over) }));
    expect(v.verdict).toBe("refused");
    expect(v.reasons[0]).toBe(reason);
  });

  it("a lead due exactly now is eligible", () => {
    expect(admitCall(input(), facts({ campaign: campaign({ lead: { state: "previewing", verdict: "retry", nextEligibleAt: at.toISOString() } }) })).verdict)
      .toBe("admitted");
  });

  it("every refusing rule is recorded, in order; the campaign's after the call's own (do not call first)", () => {
    const v = admitCall(input(), facts({ suppression: { matched: [{ id: "sup_1", version: 1, scope: "client" }], version: 1 },
      campaign: campaign({ counts: { lifetime: 6, daily: 2, rolling24h: 2, inProgress: 0 } }) }));
    expect(v.reasons).toEqual(["suppressed", "lifetime_cap", "daily_cap", "rolling_cap"]);
  });

  it("the za-cpa profile puts the SA marketing hours on a service campaign — its own words, never a sales sentence", () => {
    const za = campaign({ windowProfile: "za-cpa" });
    expect(admitCall(input(), facts({ campaign: za, salesWindow: salesShut("weekly") })).reasons).toEqual(["outside_campaign_hours"]);
    expect(admitCall(input(), facts({ campaign: za, salesWindow: salesShut("last-minutes") })).reasons).toEqual(["outside_campaign_hours"]);
    expect(admitCall(input(), facts({ campaign: za, salesWindow: salesShut("holidays-unknown") })).reasons).toEqual(["campaign_holidays_unknown"]);
    expect(admitCall(input(), facts({ campaign: za, salesWindow: salesShut("holiday") })).windowVerdict).toMatchObject({ profile: "za-cpa-2011", open: false });
    // The line-hours profile adds nothing.
    expect(admitCall(input(), facts({ salesWindow: salesShut("weekly") })).verdict).toBe("admitted");
  });

  it("a sales campaign keeps the sales rules' own words", () => {
    expect(admitCall(input({ purpose: "sales" }), facts({ campaign: campaign({ windowProfile: "za-cpa" }), salesWindow: salesShut("weekly") })).reasons)
      .toEqual(["outside_sales_hours"]);
  });

  it("a call that is not a campaign's is untouched by every campaign rule", () => {
    expect(admitCall(input({ campaign: null }), facts({ campaign: null, salesWindow: salesShut("weekly") }))).toMatchObject({ verdict: "admitted" });
    expect(admitCall(input({ campaign: undefined }), facts({ campaign: undefined })).evidence.campaign).toBeUndefined();
  });
});

/** A seeded generator, so a failure names a case that can be run again. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

describe("cap property: the admission refuses exactly when a count has reached its cap", () => {
  it("over 5 000 random counts and caps", () => {
    const r = rng(8_1), int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
    for (let i = 0; i < 5_000; i++) {
      const caps = { lifetime: int(1, 20), daily: int(1, 10), rolling24h: int(1, 10) };
      const counts = { lifetime: int(0, 22), daily: int(0, 12), rolling24h: int(0, 12), inProgress: 0 };
      const v = admitCall(input(), facts({ campaign: campaign({ caps, counts }) }));
      const over = counts.lifetime >= caps.lifetime || counts.daily >= caps.daily || counts.rolling24h >= caps.rolling24h;
      expect({ i, caps, counts, refused: v.verdict === "refused" }).toEqual({ i, caps, counts, refused: over });
      expect(v.reasons.includes("lifetime_cap")).toBe(counts.lifetime >= caps.lifetime);
      expect(v.reasons.includes("daily_cap")).toBe(counts.daily >= caps.daily);
      expect(v.reasons.includes("rolling_cap")).toBe(counts.rolling24h >= caps.rolling24h);
    }
  });
});
