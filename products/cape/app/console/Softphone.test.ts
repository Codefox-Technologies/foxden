import { describe, expect, it } from "vitest";
import { formatElapsed, formatSoftphoneError, holdUnavailableReason, refreshDelayMs, refreshRetryIn, refreshWindowFrom, REFRESH_GIVE_UP_MS, REFRESH_RETRY_MS, statusReadDue } from "./Softphone";

describe("phone credential renewal (CC-10: a working day)", () => {
  it("renews an hour's credential five minutes early, so a failed renewal has time to be tried again", () => {
    expect(refreshDelayMs(3600)).toBe(3300_000);
    // A short credential keeps the old 10 s lead, never under a second.
    expect(refreshDelayMs(120)).toBe(110_000);
    expect(refreshDelayMs(11)).toBe(1000);
  });
  it("tries a failed renewal again for two minutes, then gives up (and only then says so)", () => {
    expect(refreshRetryIn(0, 0)).toBe(REFRESH_RETRY_MS);
    expect(refreshRetryIn(0, REFRESH_GIVE_UP_MS - 1)).toBe(REFRESH_RETRY_MS);
    expect(refreshRetryIn(0, REFRESH_GIVE_UP_MS)).toBeNull();
    expect(refreshWindowFrom(null, 0, 500)).toBe(500);
    expect(refreshWindowFrom(1000, 6000, 11_000)).toBe(1000);
    // A failure, then the lid shut for 45 minutes: the first try on waking opens a new window rather than being the last.
    expect(refreshWindowFrom(1000, 6000, 6000 + 45 * 60_000)).toBe(6000 + 45 * 60_000);
    // The retries fit inside the lead: the credential in hand still works while they run.
    expect(REFRESH_GIVE_UP_MS + REFRESH_RETRY_MS).toBeLessThan(3600_000 - refreshDelayMs(3600));
  });
});

describe("softphone error line", () => {
  it("keeps both the SDK code and message without serializing sensitive fields", () => {
    const error = Object.assign(new Error("Media connection failed"), {
      code: 31003,
      token: "secret-device-token",
    });
    expect(formatSoftphoneError(error)).toBe("31003: Media connection failed");
  });

  it("explains denied microphone permission", () => {
    expect(formatSoftphoneError(new DOMException("Permission denied", "NotAllowedError")))
      .toMatch(/microphone permission.*denied/i);
  });

  it("24 Nov 2026: says the browser's own refusals in words, never their legacy code (\"9: Not supported\")", () => {
    expect(formatSoftphoneError(new DOMException("Not supported", "NotSupportedError"))).toMatch(/^The browser won’t let the console use a microphone/);
    expect(formatSoftphoneError(new DOMException("Requested device not found", "NotFoundError"))).toMatch(/^No microphone was found/);
    expect(formatSoftphoneError(new DOMException("Could not start audio source", "NotReadableError"))).toMatch(/another app/);
    expect(formatSoftphoneError(new DOMException("Something else", "AbortError"))).toBe("Something else");
  });

  it("handles ordinary errors and unknown rejections without dumping objects", () => {
    expect(formatSoftphoneError(new Error("Network unavailable"))).toBe("Network unavailable");
    expect(formatSoftphoneError({ token: "secret-device-token" })).toBe("Unable to use the softphone. Please try again.");
  });
});

describe("call elapsed time", () => {
  it.each([[0, "00:00"], [999, "00:00"], [61_500, "01:01"], [3_600_000, "60:00"]])(
    "formats %i milliseconds as %s without wrapping minutes at an hour",
    (milliseconds, expected) => expect(formatElapsed(milliseconds)).toBe(expected),
  );
});

describe("network preflight classification", () => {
  it("fails when no audio samples were collected", async () => {
    const { classifyPreflight } = await import("./softphone/twilio");
    expect(classifyPreflight({ samples: [], warnings: [] })).toBe("fail");
  });
  it("distinguishes healthy direct, relayed, and degraded media", async () => {
    const { classifyPreflight } = await import("./softphone/twilio");
    const healthy = { samples: [{}], warnings: [], stats: { rtt: { average: 80 }, jitter: { average: 4 } }, totals: { packetsLost: 0, packetsReceived: 100 } };
    expect(classifyPreflight(healthy)).toBe("pass");
    expect(classifyPreflight({ ...healthy, isTurnRequired: true })).toBe("pass_relay");
    expect(classifyPreflight({ ...healthy, stats: { ...healthy.stats, rtt: { average: 180 } } })).toBe("degraded");
    expect(classifyPreflight({ ...healthy, totals: { packetsLost: 3, packetsReceived: 97 } })).toBe("degraded");
    expect(classifyPreflight({ ...healthy, warnings: [{ name: "low-mos" }] })).toBe("degraded");
  });
});

describe("hold availability (review E0 A1)", () => {
  const base = { token: "t", identity: "i", ttlSeconds: 3600, edge: null };
  it("offers Hold on a credential that does not say otherwise (Twilio's reply is unchanged)", () => {
    expect(holdUnavailableReason({ ...base, driver: "twilio" })).toBeNull();
  });
  it("explains why Hold is off where the driver cannot hold: the caller would still hear the agent", () => {
    expect(holdUnavailableReason({ ...base, driver: "telnyx", holds: false })).toMatch(/caller would still hear you/i);
  });
});

describe("the hold dial", () => {
  it("counts down the engine's own cap (the browser cannot import it, so this pins the two together)", async () => {
    const { HOLD_CAP_SECONDS: engineCap } = await import("@/lib/engine/hold-spans");
    const { HOLD_CAP_SECONDS, clockText } = await import("./HoldDial");
    expect(HOLD_CAP_SECONDS).toBe(engineCap);
    expect([clockText(3600), clockText(3579), clockText(59.9), clockText(0)]).toEqual(["60:00", "59:39", "00:59", "00:00"]);
  });

  it("a status read never steps the dial back by its rounding or latency, but takes a real correction (review 1b M5)", async () => {
    const { nextCapDeadline } = await import("./HoldDial");
    expect(nextCapDeadline(null, 50_000)).toBe(50_000);
    expect(nextCapDeadline(50_000, 50_900)).toBe(50_000); // ceil + latency: keep what is shown
    expect(nextCapDeadline(50_000, 51_999)).toBe(50_000);
    expect(nextCapDeadline(50_000, 49_000)).toBe(49_000); // the server says less: take it
    expect(nextCapDeadline(50_000, 60_000)).toBe(60_000); // further out than noise: a correction
  });
});

describe("the busy console's status read", () => {
  /** Which of a run of 1 s poll ticks (at `at(k)`) send the status read. */
  const reads = (ticks: number, at: (k: number) => number, fast = false) => {
    let last: number | undefined;
    const sent: number[] = [];
    for (let k = 0; k < ticks; k++) if (statusReadDue(at(k), last, fast)) { last = at(k); sent.push(k); }
    return sent;
  };

  it("comes every fifth tick, a true 5 s, even when the ticks land a hair under a second apart", () => {
    expect(reads(31, k => k * 999.98)).toEqual([0, 5, 10, 15, 20, 25, 30]);
    expect(reads(31, k => k * 1000)).toEqual([0, 5, 10, 15, 20, 25, 30]);
    expect(reads(31, k => k * 1000 + (k % 3) * 40)).toEqual([0, 5, 10, 15, 20, 25, 30]); // late ticks never make it 6 s either
  });

  it("never comes on the fourth tick, and comes every tick while a consult, a pause or a supervision is open", () => {
    expect(reads(9, k => k * 1000 + (k % 2 ? 60 : 0))).toEqual([0, 5]);
    expect(reads(4, k => k * 999.98, true)).toEqual([0, 1, 2, 3]);
  });
});
