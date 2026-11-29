import { describe, expect, it } from "vitest";
import { gatewayOffWords } from "./words";

describe("gatewayOffWords", () => {
  it("says AI is off until a key is added when Admin has no key or no route", () => {
    expect(gatewayOffWords({ ok: false, problem: "gateway_has_no_key" })).toBe("AI is off until an AI key is added in Foxden Admin");
    expect(gatewayOffWords({ ok: false, problem: "gateway_not_routed" })).toBe("AI is off until an AI key is added in Foxden Admin");
  });
  it("says AI is paused for any other refusal", () => {
    expect(gatewayOffWords({ ok: false, problem: "gateway_limit_reached" })).toBe("AI is paused, nothing new is sent");
  });
  it("says nothing when the gateway works or Admin is not connected", () => {
    expect(gatewayOffWords({ ok: true, problem: null })).toBeNull();
    expect(gatewayOffWords({ ok: false, problem: "not_connected" })).toBeNull();
  });
});
