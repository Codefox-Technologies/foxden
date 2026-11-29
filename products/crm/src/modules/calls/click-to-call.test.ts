import { describe, expect, it } from "vitest";
import { callableNumbers, decideCall, pickNumber } from "./click-to-call";

// The ready case (feature on + agent set) — dials the normalized number.
const ready = { doNotCall: false, apiConfigured: true, agentId: "42" };

describe("callableNumbers", () => {
  const none = { phone: null, directPhone: null, hqPhone: null, doNotCall: false };

  it("offers the mobile first, then the direct line, then the switchboard", () => {
    expect(
      callableNumbers({ phone: "+27821234567", directPhone: "+27115550100", hqPhone: "+27115550000", doNotCall: false }).map(
        (n) => n.field,
      ),
    ).toEqual(["phone", "directPhone", "hqPhone"]);
  });

  it("skips a number that will not normalise", () => {
    expect(callableNumbers({ ...none, phone: "call me", directPhone: "+27115550100" })).toEqual([
      { field: "directPhone", e164: "+27115550100" },
    ]);
  });

  it("offers nothing for a Do-Not-Call contact, whatever numbers it holds", () => {
    expect(callableNumbers({ ...none, phone: "+27821234567", doNotCall: true })).toEqual([]);
  });
});

describe("decideCall", () => {
  it("dials the normalized number when everything is set", () => {
    expect(decideCall({ ...ready, rawNumber: "050 123 4567" })).toEqual({
      action: "dial",
      e164: "+971501234567",
    });
  });

  it("refuses Do-Not-Call before anything else — even with a valid number + setup", () => {
    expect(decideCall({ ...ready, doNotCall: true, rawNumber: "+15551234567" })).toEqual({
      action: "refuse",
      reason: "do_not_call",
    });
  });

  it("refuses a missing or unnormalizable number", () => {
    expect(decideCall({ ...ready, rawNumber: null }).action).toBe("refuse");
    expect(decideCall({ ...ready, rawNumber: "" })).toMatchObject({ reason: "no_number" });
    expect(decideCall({ ...ready, rawNumber: "123" })).toMatchObject({ reason: "invalid_number" });
  });

  it("falls back to the desktop link when the API is off or the rep has no agent id", () => {
    expect(decideCall({ ...ready, apiConfigured: false, rawNumber: "+15551234567" })).toEqual({
      action: "fallback",
      reason: "not_configured",
    });
    expect(decideCall({ ...ready, agentId: null, rawNumber: "+15551234567" })).toEqual({
      action: "fallback",
      reason: "no_agent",
    });
  });
});

describe("pickNumber", () => {
  const contact = { phone: "+27821234567", directPhone: "+27115550100", hqPhone: "+27115550000" };

  it("dials the mobile when nothing is named, and the named field otherwise", () => {
    expect(pickNumber(contact, {})).toEqual({ field: "phone" });
    expect(pickNumber(contact, { field: "hqPhone" })).toEqual({ field: "hqPhone" });
  });

  it("finds a raw number among the contact's own, in any format", () => {
    expect(pickNumber(contact, { number: "+27 11 555 0100" })).toEqual({ field: "directPhone" });
    expect(pickNumber(contact, { number: "+27115550000" })).toEqual({ field: "hqPhone" });
  });

  it("refuses a number that is not on the record, and never falls back to the mobile", () => {
    expect(pickNumber(contact, { number: "+27119999999" })).toEqual({ refuse: "number_not_on_record" });
    expect(pickNumber(contact, { number: "not a number" })).toEqual({ refuse: "number_not_on_record" });
    expect(pickNumber(contact, { number: "" })).toEqual({ refuse: "number_not_on_record" });
    expect(pickNumber(contact, { field: "phone", number: "+27119999999" })).toEqual({ refuse: "number_not_on_record" });
  });

  it("takes a field and a number together only when they are the same line", () => {
    expect(pickNumber(contact, { field: "directPhone", number: "+27115550100" })).toEqual({ field: "directPhone" });
    expect(pickNumber(contact, { field: "phone", number: "+27115550100" })).toEqual({ refuse: "field_number_mismatch" });
  });

  it("accepts either field when two hold the same number", () => {
    const shared = { ...contact, directPhone: "+27115550000" };
    expect(pickNumber(shared, { number: "+27115550000" })).toEqual({ field: "directPhone" });
    expect(pickNumber(shared, { field: "hqPhone", number: "+27115550000" })).toEqual({ field: "hqPhone" });
  });
});
