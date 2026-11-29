import { describe, it, expect } from "vitest";
import { normalizeMeetingUrl, detectPlatform } from "./meeting-url";

describe("normalizeMeetingUrl — Google Meet", () => {
  it("accepts a bare Meet code", () => {
    const r = normalizeMeetingUrl("bef-dcrx-uik");
    expect(r).toMatchObject({ url: "https://meet.google.com/bef-dcrx-uik", platform: "google_meet", error: null });
  });

  it("lowercases and re-hyphens a code", () => {
    expect(normalizeMeetingUrl("BEF-DCRX-UIK").url).toBe("https://meet.google.com/bef-dcrx-uik");
    expect(normalizeMeetingUrl("befdcrxuik").url).toBe("https://meet.google.com/bef-dcrx-uik");
  });

  it("adds a missing protocol", () => {
    expect(normalizeMeetingUrl("meet.google.com/bef-dcrx-uik").url).toBe(
      "https://meet.google.com/bef-dcrx-uik"
    );
  });

  it("strips authuser/pli tracking so the bot uses its OWN account", () => {
    expect(normalizeMeetingUrl("https://meet.google.com/bef-dcrx-uik?pli=1&authuser=2").url).toBe(
      "https://meet.google.com/bef-dcrx-uik"
    );
  });

  it("unwraps an email-wrapped link", () => {
    expect(normalizeMeetingUrl(" <https://meet.google.com/bef-dcrx-uik> ").url).toBe(
      "https://meet.google.com/bef-dcrx-uik"
    );
  });

  it("keeps a /lookup nickname link's path", () => {
    expect(normalizeMeetingUrl("https://meet.google.com/lookup/abcd1234").url).toBe(
      "https://meet.google.com/lookup/abcd1234"
    );
  });

  it("recovers a valid Meet URL from a doubled/concatenated paste", () => {
    // Real bug seen in prod: someone's link ended up stored as
    // "meet.google.com/gwh-sncp-fmghttps://meet.google.com/gwh-sncp-fmg".
    // The URL parser happily accepts this (hostname = meet.google.com), and
    // before the fix, we'd store the whole broken path as the canonical URL,
    // sending anyone who clicked "Join call" to a Google 404 page. Now we
    // extract the first Meet-code substring and use it.
    expect(
      normalizeMeetingUrl("meet.google.com/gwh-sncp-fmghttps://meet.google.com/gwh-sncp-fmg").url
    ).toBe("https://meet.google.com/gwh-sncp-fmg");
    // And the already-schemed version of the same bug.
    expect(
      normalizeMeetingUrl(
        "https://meet.google.com/gwh-sncp-fmghttps://meet.google.com/gwh-sncp-fmg"
      ).url
    ).toBe("https://meet.google.com/gwh-sncp-fmg");
    // Trailing junk after a code (a stray character, a rogue paste) — same treatment.
    expect(normalizeMeetingUrl("meet.google.com/abc-defg-hij?xxx=yyy").url).toBe(
      "https://meet.google.com/abc-defg-hij"
    );
  });
});

describe("normalizeMeetingUrl — Zoom", () => {
  it("preserves the pwd query (required to join)", () => {
    const r = normalizeMeetingUrl("https://us02web.zoom.us/j/89012345678?pwd=Xy9");
    expect(r.platform).toBe("zoom");
    expect(r.url).toBe("https://us02web.zoom.us/j/89012345678?pwd=Xy9");
  });

  it("normalizes a protocol-less zoom link", () => {
    expect(normalizeMeetingUrl("zoom.us/j/1234567890").url).toBe("https://zoom.us/j/1234567890");
  });

  it("accepts a raw meeting ID with spaces", () => {
    expect(normalizeMeetingUrl("890 1234 5678").url).toBe("https://zoom.us/j/89012345678");
  });

  it("rejects a too-short numeric ID with a helpful error", () => {
    const r = normalizeMeetingUrl("12345");
    expect(r.url).toBeNull();
    expect(r.error).toMatch(/Zoom/i);
  });
});

describe("normalizeMeetingUrl — Teams & misc", () => {
  it("keeps the full Teams meetup-join URL (context preserved)", () => {
    const u = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc/0?context=%7b%7d";
    const r = normalizeMeetingUrl(u);
    expect(r.platform).toBe("teams");
    expect(r.url).toBe(u);
  });

  it("lets an unrecognized but valid URL through as unknown", () => {
    const r = normalizeMeetingUrl("https://example.com/whatever");
    expect(r.platform).toBe("unknown");
    expect(r.url).toBe("https://example.com/whatever");
  });

  it("errors on garbage", () => {
    const r = normalizeMeetingUrl("lunch tomorrow");
    expect(r.url).toBeNull();
    expect(r.error).toBeTruthy();
  });

  it("is idle (no error) on empty input", () => {
    expect(normalizeMeetingUrl("")).toEqual({ url: null, platform: "unknown", error: null });
  });
});

describe("normalizeMeetingUrl: length cap", () => {
  const notRecognised = normalizeMeetingUrl("lunch tomorrow");

  it("refuses a 100,000 character input with a long run of > as not recognised, quickly", () => {
    const started = performance.now();
    const r = normalizeMeetingUrl("x" + ">".repeat(100_000) + "y");
    const elapsed = performance.now() - started;
    expect(r).toEqual(notRecognised);
    expect(elapsed).toBeLessThan(100);
  });

  it("refuses a link one character over 2,048, and accepts one of exactly 2,048", () => {
    const base = "https://us02web.zoom.us/j/89012345678?pwd=";
    const exact = base + "a".repeat(2048 - base.length);
    expect(normalizeMeetingUrl(exact).url).toBe(exact);
    expect(normalizeMeetingUrl(exact + "a")).toEqual(notRecognised);
  });

  it("still accepts a Zoom link with a 1,500 character query", () => {
    const u = "https://us02web.zoom.us/j/89012345678?pwd=" + "Xy9".repeat(500);
    const r = normalizeMeetingUrl(u);
    expect(r.platform).toBe("zoom");
    expect(r.url).toBe(u);
  });

  it("still unwraps links pasted in angle brackets or quotes with trailing spaces", () => {
    expect(normalizeMeetingUrl("<https://meet.google.com/abc-defg-hij>").url).toBe(
      "https://meet.google.com/abc-defg-hij"
    );
    expect(normalizeMeetingUrl('"https://zoom.us/j/1234567890"   ').url).toBe("https://zoom.us/j/1234567890");
  });
});

describe("detectPlatform", () => {
  it("classifies by host", () => {
    expect(detectPlatform("https://meet.google.com/x")).toBe("google_meet");
    expect(detectPlatform("https://zoom.us/j/1")).toBe("zoom");
    expect(detectPlatform("https://teams.microsoft.com/l/x")).toBe("teams");
    expect(detectPlatform("https://teams.live.com/meet/x")).toBe("teams");
    expect(detectPlatform("https://example.com")).toBe("unknown");
    expect(detectPlatform("https://teams.microsoft.com.evil.example/meet/x")).toBe("unknown");
    expect(detectPlatform("https://example.com/teams.microsoft.com/meet/x")).toBe("unknown");
  });
});
