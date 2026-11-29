import { describe, expect, it } from "vitest";
import { localDateOf } from "@/lib/reports/zone";
import { capsFreeAt, countsAt, decideRetry, type AttemptStatus, type PriorAttempt } from "./retry";
import { ABANDON_LOCKOUT_HOURS, RETRY_LIMITS, type CampaignCaps, type OutcomeFlags, type RetryRule } from "./types";

/**
 * Plan 03 P7, red first: the cap property tests. Whatever the history, the zone, the rules and the outcome, a retry the
 * engine plans never lands where a cap is already reached — the callee's local day, any 24 hours, the lead's lifetime —
 * never sooner than the minimum delay, never sooner than 72 hours after an abandoned answer, and never at all after an
 * opt-out or a terminal outcome. A seeded generator, so a failure names a case that can be run again.
 */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const ZONES = ["Africa/Johannesburg", "Europe/London", "America/New_York", "Australia/Sydney"];
const HOUR = 3_600_000, DAY = 24 * HOUR;
/** Around both of 2026's European clock changes and an ordinary week. */
const STARTS = [Date.parse("2026-03-27T12:00:00Z"), Date.parse("2026-10-23T12:00:00Z"), Date.parse("2026-10-12T12:00:00Z")];
const NO: OutcomeFlags = { humanAnswered: false, contact: false, success: false, optOut: false, terminal: false, callback: false, machine: false };
const SYSTEM = ["busy", "no-answer", "network-failure", "failed", "cancelled-by-us", "agent-lost", "invalid-number"] as const;

function inDay(dials: Date[], t: number, zone: string) { const d = localDateOf(t, zone); return dials.filter(x => x.getTime() <= t && localDateOf(x.getTime(), zone) === d).length; }
function inWindow(dials: Date[], t: number) { return dials.filter(x => x.getTime() <= t && x.getTime() > t - DAY).length; }

describe("capsFreeAt", () => {
  it("is the earliest instant at or after `from` where neither the day's nor the window's cap is reached (4 000 cases)", () => {
    const r = rng(53), int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
    for (let i = 0; i < 4_000; i++) {
      const zone = ZONES[int(0, ZONES.length - 1)], start = STARTS[int(0, STARTS.length - 1)];
      const dials = Array.from({ length: int(0, 8) }, () => new Date(start + Math.floor(r() * 2 * DAY))).sort((a, b) => a.getTime() - b.getTime());
      const caps: CampaignCaps = { lifetime: 20, daily: int(1, 4), rolling24h: int(1, 4) };
      const from = Math.max(start + Math.floor(r() * 2 * DAY), dials.at(-1)?.getTime() ?? 0);
      const t = capsFreeAt(dials, caps, zone, new Date(from)).getTime();
      const c = countsAt(dials, zone, new Date(t));
      expect({ i, t: t >= from, daily: c.daily < caps.daily, rolling: c.rolling24h < caps.rolling24h })
        .toEqual({ i, t: true, daily: true, rolling: true });
      expect(c).toEqual({ daily: inDay(dials, t, zone), rolling24h: inWindow(dials, t) });
      // Earliest: a moment before it (and not before `from`) still hits a cap.
      if (t > from) {
        const b = countsAt(dials, zone, new Date(t - 1));
        expect({ i, blocked: b.daily >= caps.daily || b.rolling24h >= caps.rolling24h }).toEqual({ i, blocked: true });
      }
    }
  });
});

describe("decideRetry never plans a call a cap or a flag forbids", () => {
  it("over 6 000 random leads, histories, rules and outcomes", () => {
    const r = rng(81), int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1)), pick = <T,>(xs: readonly T[]) => xs[int(0, xs.length - 1)];
    const codes = ["interested", "call_back_later", "left_voicemail", "do_not_call", "not_interested", ...SYSTEM];
    for (let i = 0; i < 6_000; i++) {
      const zone = pick(ZONES), start = pick(STARTS);
      const caps: CampaignCaps = { lifetime: int(1, 8), daily: int(1, 4), rolling24h: int(1, 4) };
      const rules: RetryRule[] = Array.from({ length: int(0, 4) }, () => ({ outcomes: [pick(codes.filter(c => c !== "invalid-number" && c !== "do_not_call"))],
        numberKinds: r() < 0.3 ? [pick(["mobile", "landline"] as const)] : null,
        delaysMinutes: Array.from({ length: int(1, 3) }, () => int(RETRY_LIMITS.minDelayMinutes, 3 * 24 * 60)), cap: int(1, 5), advance: r() < 0.5 }));
      const numbers = Array.from({ length: int(1, 3) }, (_, n) => ({ id: `lnm_${n}`, position: n + 1, active: r() < 0.85, kind: pick(["mobile", "landline"] as const) }));
      const prior: PriorAttempt[] = Array.from({ length: int(0, 6) }, () => ({ status: pick(codes), numberKind: pick(["mobile", "landline"] as const) }));
      const endedAt = start + Math.floor(r() * DAY);
      const personDials = [...Array.from({ length: int(0, 5) }, () => new Date(endedAt - Math.floor(r() * 2 * DAY))), new Date(endedAt - 60_000)]
        .sort((a, b) => a.getTime() - b.getTime());
      const code = pick(codes);
      const flags: OutcomeFlags = code === "do_not_call" ? { ...NO, optOut: true, terminal: true, humanAnswered: true, contact: true }
        : code === "not_interested" ? { ...NO, terminal: true, humanAnswered: true, contact: true }
        : code === "call_back_later" ? { ...NO, callback: true, humanAnswered: true } : { ...NO, humanAnswered: true };
      const status: AttemptStatus = (SYSTEM as readonly string[]).includes(code) ? { kind: "system", code: code as typeof SYSTEM[number] }
        : { kind: "agent", code, flags, callbackBooked: r() < 0.3 };
      const v = decideRetry({ rules, caps, zone, endedAt: new Date(endedAt), numberId: pick(numbers).id, status, prior, personDials, numbers });
      if (v.kind !== "retry") continue;
      const t = v.at.getTime();
      const c = countsAt(personDials, zone, v.at);
      expect({ i, optOut: flags.optOut, terminal: status.kind === "agent" && flags.terminal }).toEqual({ i, optOut: false, terminal: false });
      expect({ i, lifetime: prior.length + 1 < caps.lifetime, daily: c.daily < caps.daily, rolling: c.rolling24h < caps.rolling24h,
        minDelay: t >= endedAt + RETRY_LIMITS.minDelayMinutes * 60_000 }).toEqual({ i, lifetime: true, daily: true, rolling: true, minDelay: true });
      if (code === "agent-lost") expect(t).toBeGreaterThanOrEqual(endedAt + ABANDON_LOCKOUT_HOURS * HOUR);
      const next = numbers.find(n => n.id === v.numberId);
      expect({ i, active: next?.active && next.id !== v.retire }).toEqual({ i, active: true });
    }
  });
});

describe("a simulated campaign never calls past its caps", () => {
  it("dialling each lead at its planned time (500 leads, random outcomes): every local day, every 24 hours and every lifetime stays within the caps", () => {
    const r = rng(2026), int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1)), pick = <T,>(xs: readonly T[]) => xs[int(0, xs.length - 1)];
    const outcomes = ["busy", "no-answer", "cancelled-by-us", "network-failure", "agent-lost", "left_voicemail", "call_back_later"] as const;
    const rules: RetryRule[] = [
      { outcomes: ["busy"], numberKinds: null, delaysMinutes: [10, 20], cap: 9, advance: false },
      { outcomes: ["no-answer", "cancelled-by-us", "network-failure"], numberKinds: null, delaysMinutes: [10], cap: 9, advance: true },
      { outcomes: ["agent-lost", "left_voicemail", "call_back_later"], numberKinds: null, delaysMinutes: [30], cap: 9, advance: true },
    ];
    for (let lead = 0; lead < 500; lead++) {
      const zone = pick(ZONES), caps: CampaignCaps = { lifetime: int(2, 12), daily: int(1, 3), rolling24h: int(1, 4) };
      const numbers = [{ id: "a", position: 1, active: true, kind: "mobile" as const }, { id: "b", position: 2, active: true, kind: "landline" as const }];
      const dials: Date[] = [], prior: PriorAttempt[] = [];
      let t = pick(STARTS), numberId = "a";
      for (let n = 0; n < 40; n++) {
        dials.push(new Date(t));
        const code = pick(outcomes), endedAt = t + int(5, 90) * 1000;
        const status: AttemptStatus = code === "left_voicemail" || code === "call_back_later"
          ? { kind: "agent", code, flags: { ...NO, machine: code === "left_voicemail", callback: code === "call_back_later" }, callbackBooked: false }
          : { kind: "system", code };
        const v = decideRetry({ rules, caps, zone, endedAt: new Date(endedAt), numberId, status, prior: [...prior], personDials: [...dials], numbers });
        prior.push({ status: code, numberKind: numbers.find(x => x.id === numberId)!.kind });
        if (v.kind !== "retry") break;
        t = v.at.getTime(); numberId = v.numberId;
      }
      expect({ lead, lifetime: dials.length <= caps.lifetime }).toEqual({ lead, lifetime: true });
      for (const d of dials) {
        expect({ lead, day: inDay(dials, d.getTime(), zone) <= caps.daily, window: inWindow(dials, d.getTime()) <= caps.rolling24h })
          .toEqual({ lead, day: true, window: true });
      }
    }
  });
});
