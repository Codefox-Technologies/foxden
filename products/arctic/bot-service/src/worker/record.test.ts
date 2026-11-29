import { describe, it, expect } from "vitest";
import { newRecordingId, segmentFileName } from "./record.js";

/**
 * Pure filename/id logic for multi-recording segments. The ffmpeg lifecycle
 * itself is VPS-verified (spawns Xvfb/PulseAudio/ffmpeg), but the naming — which
 * is what keeps two segments of one call from overwriting each other, and what
 * the app's recording proxy reconstructs — is pure and must stay in lock-step.
 */
describe("segmentFileName", () => {
  it("names a segment `${botId}-${recordingId}.mp4`", () => {
    expect(segmentFileName("bot_abc123", "deadbeef")).toBe("bot_abc123-deadbeef.mp4");
  });

  it("gives distinct files to distinct segments of the same bot", () => {
    const a = segmentFileName("bot_abc123", "seg1aaaa");
    const b = segmentFileName("bot_abc123", "seg2bbbb");
    expect(a).not.toBe(b);
    // Same prefix (same bot), different stem — the whole point: a later start
    // never clobbers an earlier segment's mp4.
    expect(a.startsWith("bot_abc123-")).toBe(true);
    expect(b.startsWith("bot_abc123-")).toBe(true);
  });

  it("produces a stem the bot-service recordings route accepts (hyphen-safe)", () => {
    const stem = segmentFileName("bot_abc123", newRecordingId()).replace(/\.mp4$/, "");
    // Mirrors server.ts's `/^[a-zA-Z0-9_-]+$/` guard — no separators/traversal.
    expect(stem).toMatch(/^[a-zA-Z0-9_-]+$/);
  });
});

describe("newRecordingId", () => {
  it("is a short, url/filename-safe token", () => {
    const id = newRecordingId();
    expect(id).toMatch(/^[a-f0-9]{8}$/);
  });

  it("is unique across starts (no two segments collide)", () => {
    const ids = new Set(Array.from({ length: 200 }, () => newRecordingId()));
    expect(ids.size).toBe(200);
  });
});
