import { describe, expect, it } from "vitest";
import { DEFAULT_TELNYX_OUTBOUND_PROFILE } from "@/lib/outbound/provider-profile";
import { priceTerms, telnyxLegBill, terminationRateOf, twilioLegBill, unratedIsBounded, UNRATED_TERMINATION_USD_PER_MIN, type JsonGet } from "./billing";

describe("RSV-5: the bounded maximum", () => {
  it("prices every term for its longest, in whole billing increments, rounded up", () => {
    const q = priceTerms([{ charge: "termination", count: 1, seconds: 7260 }, { charge: "conference", count: 2, seconds: 7260 }, { charge: "browser", count: 1, seconds: 61 }],
      { termination: { usdPerMin: 0.005, incrementSeconds: 60, source: "cdr" }, conference: { usdPerMin: 0.002, incrementSeconds: 60, source: "cdr" },
        browser: { usdPerMin: 0.004, incrementSeconds: 1, source: "cdr" } }, { country: "US", kind: "unknown" });
    // 7260 s = 121 whole minutes; the browser leg bills per second.
    expect(q.lines.map(l => [l.charge, l.billedMinutes, l.usd])).toEqual([["termination", 121, 0.605], ["conference", 121, 0.484], ["browser", 1.016667, 0.004067]]);
    expect(q.usd).toBe(1.093067);
  });

  it("a destination never billed is priced at the profile's own ceiling — a true bound, since Telnyx refuses anything dearer", () => {
    expect(UNRATED_TERMINATION_USD_PER_MIN).toBe(DEFAULT_TELNYX_OUTBOUND_PROFILE.maxDestinationRate);
    const q = priceTerms([{ charge: "termination", count: 1, seconds: 7260 }, { charge: "recording", count: 1, seconds: 60 }], {}, { country: "ZA", kind: "mobile" });
    expect(q.lines.map(l => [l.charge, l.usdPerMin, l.source])).toEqual([["termination", 0.5, "unrated-bound"], ["recording", 0.01, "unrated-bound"]]);
    // A 2 h call to an unrated SA mobile cannot fit D11's USD 25 a day.
    expect(q.usd).toBeGreaterThan(25);
  });
});

describe("the bill: one leg's Telnyx detail records", () => {
  const leg = "bc3cf462-c59c-11f1-9bcb-02420a0df420", session = "bc39f55a-c59c-11f1-9d9c-02420a0df420";
  /** Shapes as read live (ids and fields from the account's own records). */
  const records: Record<string, Record<string, unknown>[]> = {
    "call-control": [{ id: leg, telnyx_leg_id: leg, cost: "0.002", currency: "USD", billed_sec: 60, rate: "0.002", direction: "outbound" }],
    "sip-trunking": [{ id: leg, cost: "0.005", currency: "USD", billed_sec: 60, rate: "0.005", direction: "outbound", country_iso: "US", tn_type: "DID" },
      { id: "someone-else", cost: "9", currency: "USD", direction: "outbound" }],
    "conference-participant": [{ uuid: "p1", call_leg_id: leg, cost: "0.002", currency: "USD", billed_sec: 60 }],
    recording: [], webrtc: [],
  };
  const asked: Array<[string, Record<string, string> | undefined]> = [];
  const get: JsonGet = async (path, query) => {
    asked.push([path, query]);
    if (path.startsWith("/v2/calls/")) return { data: { call_leg_id: leg, call_session_id: session, is_alive: false } };
    return { data: records[query!["filter[record_type]"]] ?? [] };
  };

  it("reads the leg's ids, then each record type by its session filter, and keeps only that leg's records", async () => {
    const bill = await telnyxLegBill(get, "v3:abc");
    expect(bill.error).toBeUndefined();
    expect(bill.records.map(r => [r.type, r.cost])).toEqual([["call-control", 0.002], ["sip-trunking", 0.005], ["conference-participant", 0.002]]);
    expect(bill.usd).toBe(0.009);
    expect(asked[0][0]).toBe("/v2/calls/v3%3Aabc");
    expect(asked.find(([, q]) => q?.["filter[record_type]"] === "conference-participant")?.[1]).toMatchObject({ "filter[call_session_id]": session });
    expect(asked.find(([, q]) => q?.["filter[record_type]"] === "sip-trunking")?.[1]).toMatchObject({ "filter[telnyx_session_id]": session });
    expect(terminationRateOf(bill)).toEqual({ usdPerMin: 0.005, incrementSeconds: 60 });
  });

  it("a read that fails is no bill — never a partial total", async () => {
    const failing: JsonGet = async path => { if (path === "/v2/detail_records") throw new Error("HTTP 429"); return { data: { call_leg_id: leg, call_session_id: session } }; };
    expect(await telnyxLegBill(failing, "v3:abc")).toMatchObject({ error: "HTTP 429", usd: 0 });
    expect(await telnyxLegBill(async () => ({ data: {} }), "v3:abc")).toMatchObject({ error: "call_ids_unread" });
  });
});

/**
 * tw-parity review I1: Twilio's bill is the Call resource's own `price` (negative, in `price_unit`), there
 * once the call is over — often a little later. Until it is, the leg says so (`pricePending`) with its duration, so the
 * ledger can settle at the declared rate × billed minutes rather than hold the 2 h maximum all day.
 */
describe("the Twilio bill: the Call's price", () => {
  const read = (c: { status: string; price: string | null; priceUnit?: string | null; duration?: string | null } | null | Error) =>
    async () => { if (c instanceof Error) throw c; return c && { priceUnit: "USD", duration: "61", ...c }; };
  it("a priced call is its leg's bill: the price's size, in USD, with the minutes it billed", async () => {
    const bill = await twilioLegBill(read({ status: "completed", price: "-0.02800" }), "CA1");
    expect(bill).toMatchObject({ callControlId: "CA1", usd: 0.028, seconds: 61, pricePending: false, covers: ["termination", "platform", "browser"],
      records: [{ type: "call", id: "CA1", cost: 0.028, currency: "USD", billedSeconds: 61 }] });
    expect(bill.error).toBeUndefined();
  });
  it("no price yet on a call that is over: pending, with its duration — never a bill of zero", async () => {
    expect(await twilioLegBill(read({ status: "completed", price: null }), "CA1")).toMatchObject({ records: [], usd: 0, seconds: 61, pricePending: true });
    expect(await twilioLegBill(read({ status: "no-answer", price: null, duration: "0" }), "CA1")).toMatchObject({ seconds: 0, pricePending: true });
  });
  it("a call still up, another currency, a 404 or a failed read is no bill", async () => {
    expect((await twilioLegBill(read({ status: "in-progress", price: null }), "CA1")).error).toBe("call_not_over");
    expect((await twilioLegBill(read({ status: "completed", price: "-0.5", priceUnit: "EUR" }), "CA1")).error).toBe("price_unit_EUR");
    expect((await twilioLegBill(read(null), "CA1")).error).toBe("call_not_found");
    expect((await twilioLegBill(read(new Error("timeout of 2000ms exceeded")), "CA1")).error).toBe("timeout of 2000ms exceeded");
  });
  it("review I2: only Telnyx's unrated bound is a ceiling (its profile refuses dearer destinations); Twilio has none", () => {
    expect([unratedIsBounded("telnyx"), unratedIsBounded("twilio")]).toEqual([true, false]);
  });
});
