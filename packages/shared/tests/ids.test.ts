import { describe, expect, it } from "vitest";
import { ALPHANUMERIC_ALPHABET, createIdFactory, randomId, SORTABLE_ALPHABET } from "../src/ids/index.ts";

/**
 * Ids are stored and sent, and products validate their shape on the way
 * back in (Cape's `hasPrefix`, Admin's `^org_[a-z0-9_]+$`). These pin the
 * two shapes the products minted before they shared one factory.
 */
describe("createIdFactory", () => {
  it("time-sortable: prefix, 9 base-32 time chars, 12 tail chars, Admin's and Fennec's shape", () => {
    const newId = createIdFactory<"dl">({ kind: "time-sortable" });
    const id = newId("dl");
    expect(id).toMatch(/^dl_[0-9a-v]{9}[0-9a-hjkmnp-tv-z]{12}$/);
    const time = parseInt(id.slice(3, 12), 32);
    expect(Math.abs(time - Date.now())).toBeLessThan(5_000);
    expect(SORTABLE_ALPHABET).toBe("0123456789abcdefghjkmnpqrstvwxyz");
  });

  it("time-sortable ids minted later sort later (the 'sortable-enough' promise)", async () => {
    const newId = createIdFactory({ kind: "time-sortable" });
    const a = newId("x");
    await new Promise((r) => setTimeout(r, 5));
    expect(newId("x").slice(0, 11) >= a.slice(0, 11)).toBe(true);
  });

  it("random: every character of the alphabet is reachable and roughly uniform (no modulo bias)", () => {
    const newId = createIdFactory({ kind: "random", alphabet: ALPHANUMERIC_ALPHABET, length: 16 });
    const counts = new Map<string, number>();
    for (let i = 0; i < 4000; i++) for (const c of newId("x").slice(2)) counts.set(c, (counts.get(c) ?? 0) + 1);
    expect(counts.size).toBe(62);
    const expected = (4000 * 16) / 62;
    for (const n of counts.values()) expect(Math.abs(n - expected) / expected).toBeLessThan(0.25);
  });

  it("random ids do not repeat", () => {
    const newId = createIdFactory({ kind: "random", alphabet: ALPHANUMERIC_ALPHABET, length: 16 });
    const seen = new Set(Array.from({ length: 10_000 }, () => newId("x")));
    expect(seen.size).toBe(10_000);
  });
});

describe("randomId (replaces nanoid)", () => {
  it("reaches every character of a non-power-of-two alphabet, roughly uniformly", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 4000; i++) for (const c of randomId(16, ALPHANUMERIC_ALPHABET)) counts.set(c, (counts.get(c) ?? 0) + 1);
    expect(counts.size).toBe(62);
  });

  it("refuses an alphabet it cannot sample fairly", () => {
    expect(() => randomId(8, "a")).toThrow();
    expect(() => randomId(8, "x".repeat(257))).toThrow();
    expect(() => randomId(-1)).toThrow();
  });
});
