import { describe, it, expect } from "vitest";
import { KNOCK_GRACE_MS, REFUSAL_COOLDOWN_MS, redispatchBlock } from "./knock-guard";

const NOW = Date.parse("2026-10-07T10:11:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("redispatchBlock", () => {
  it("refuses to replace a bot that is still knocking", () => {
    for (const status of ["scheduled", "joining", "waiting_admission"] as const) {
      const block = redispatchBlock(
        { status, botId: "bot_1", botDispatchedAt: ago(30_000), platform: "google_meet" },
        NOW
      );
      expect(block?.reason).toBe("knocking");
      expect(block?.retryAfterSec).toBe((KNOCK_GRACE_MS - 30_000) / 1000);
    }
  });

  it("lets a wedged join be replaced once the grace has passed", () => {
    expect(
      redispatchBlock(
        { status: "joining", botId: "bot_1", botDispatchedAt: ago(KNOCK_GRACE_MS), platform: "google_meet" },
        NOW
      )
    ).toBeNull();
  });

  it("never blocks a rejoin of a bot that was in the call", () => {
    expect(
      redispatchBlock(
        { status: "in_call", botId: "bot_1", botDispatchedAt: ago(5_000), platform: "google_meet" },
        NOW
      )
    ).toBeNull();
  });

  it("holds a fresh Meet refusal for the cooldown, and only Meet's", () => {
    const refused = {
      status: "failed" as const,
      botId: null,
      failureCode: "join_blocked" as const,
      botDispatchedAt: ago(10_000),
    };
    expect(redispatchBlock({ ...refused, platform: "google_meet" }, NOW)?.reason).toBe("cooling_down");
    expect(redispatchBlock({ ...refused, platform: "zoom" }, NOW)).toBeNull();
    expect(
      redispatchBlock({ ...refused, platform: "google_meet", botDispatchedAt: ago(REFUSAL_COOLDOWN_MS) }, NOW)
    ).toBeNull();
  });

  it("holds a fresh Meet denial for the same cooldown, with its own words", () => {
    const denied = {
      status: "failed" as const,
      botId: null,
      failureCode: "admission_denied" as const,
      botDispatchedAt: ago(10_000),
    };
    const block = redispatchBlock({ ...denied, platform: "google_meet" }, NOW);
    expect(block?.reason).toBe("cooling_down");
    expect(block?.retryAfterSec).toBe((REFUSAL_COOLDOWN_MS - 10_000) / 1000);
    expect(block?.error).toMatch(/denied the bot's request to join/);
    expect(block?.error).not.toMatch(/turned the bot away/);
    // Teams has no knock-and-withdraw throttle to protect.
    expect(redispatchBlock({ ...denied, platform: "teams" }, NOW)).toBeNull();
    expect(
      redispatchBlock({ ...denied, platform: "google_meet", botDispatchedAt: ago(REFUSAL_COOLDOWN_MS) }, NOW)
    ).toBeNull();
  });

  it("fails open on rows dispatched before the timestamp existed", () => {
    expect(redispatchBlock({ status: "joining", botId: "bot_1", platform: "google_meet" }, NOW)).toBeNull();
    expect(
      redispatchBlock(
        { status: "failed", botId: null, failureCode: "join_blocked", platform: "google_meet" },
        NOW
      )
    ).toBeNull();
  });
});
