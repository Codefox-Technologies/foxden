import { describe, expect, it } from "vitest";
import { deriveStatus, type LifecycleTimestamps } from "./lifecycle";

const now = new Date("2026-08-14T12:00:00Z");
const past = new Date("2026-08-01T00:00:00Z");
const t = (o: Partial<LifecycleTimestamps>): LifecycleTimestamps => ({
  sentAt: null, completedAt: null, declinedAt: null, voidedAt: null, expiresAt: null, ...o,
});

describe("deriveStatus precedence: voided > declined > completed > expired > pending > draft", () => {
  it("maps the base cases", () => {
    expect(deriveStatus(t({}), now)).toBe("draft");
    expect(deriveStatus(t({ sentAt: past }), now)).toBe("pending");
    expect(deriveStatus(t({ sentAt: past, completedAt: past }), now)).toBe("completed");
    expect(deriveStatus(t({ sentAt: past, declinedAt: past }), now)).toBe("declined");
    expect(deriveStatus(t({ sentAt: past, voidedAt: past }), now)).toBe("voided");
    expect(deriveStatus(t({ sentAt: past, expiresAt: past }), now)).toBe("expired");
    expect(deriveStatus(t({ expiresAt: past }), now)).toBe("draft");
  });
  it("expiry does not fire before its time and never beats completion", () => {
    const future = new Date("2026-09-01T00:00:00Z");
    expect(deriveStatus(t({ sentAt: past, expiresAt: future }), now)).toBe("pending");
    expect(deriveStatus(t({ sentAt: past, completedAt: past, expiresAt: past }), now)).toBe("completed");
  });
  it("every timestamp combination derives exactly one status", () => {
    const opts = [null, past];
    for (const sentAt of opts) for (const completedAt of opts)
      for (const declinedAt of opts) for (const voidedAt of opts) for (const expiresAt of opts) {
        const s = deriveStatus(t({ sentAt, completedAt, declinedAt, voidedAt, expiresAt }), now);
        expect(["draft", "pending", "completed", "declined", "voided", "expired"]).toContain(s);
        if (voidedAt) expect(s).toBe("voided");
        else if (declinedAt) expect(s).toBe("declined");
        else if (completedAt) expect(s).toBe("completed");
        else if (sentAt && expiresAt) expect(s).toBe("expired");
        else if (sentAt) expect(s).toBe("pending");
        else expect(s).toBe("draft");
      }
  });
});
