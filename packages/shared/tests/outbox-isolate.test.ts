import { describe, expect, it } from "vitest";
import { PROBE_BUDGET, isContentRefusal, postIsolating, type SendOutcome } from "../src/contracts/outbox-isolate.ts";

const rows = (n: number) => Array.from({ length: n }, (_, i) => i);

/** A receiver that refuses any batch holding a row in `bad`, accepts the rest, and counts its requests. */
function receiver(bad: number[], otherwise: SendOutcome = { kind: "accepted" }) {
  const seen: number[][] = [];
  const send = async (group: number[]): Promise<SendOutcome> => {
    seen.push(group);
    if (group.some((r) => bad.includes(r))) return { kind: "refused", error: "400 bad" };
    return otherwise;
  };
  return { send, seen };
}

describe("which statuses are about the content", () => {
  it("splits only for 400, 413 and 422", () => {
    for (const s of [400, 413, 422]) expect(isContentRefusal(s)).toBe(true);
    // The secret, the path, the clock, a busy or down receiver: the whole delivery, never worth splitting for.
    for (const s of [401, 403, 404, 405, 408, 409, 429, 500, 502, 503, 504]) expect(isContentRefusal(s)).toBe(false);
  });
});

describe("postIsolating", () => {
  it("posts an accepted batch in one request", async () => {
    const { send, seen } = receiver([]);
    const r = await postIsolating(rows(10), send);
    expect(r.accepted).toEqual(rows(10));
    expect(r.refused).toEqual([]);
    expect(r.failed).toEqual([]);
    expect(seen).toHaveLength(1);
  });

  it("attack: one refused row among a hundred no longer holds back the other ninety-nine", async () => {
    const { send, seen } = receiver([37]);
    const r = await postIsolating(rows(100), send);
    expect(r.refused).toEqual([{ rows: [37], error: "400 bad" }]);
    expect(r.failed).toEqual([]);
    expect([...r.accepted].sort((a, b) => a - b)).toEqual(rows(100).filter((i) => i !== 37));
    expect(seen.length).toBeLessThanOrEqual(PROBE_BUDGET);
  });

  it("with several refused rows, each flush stays within its budget and the flushes together post every good row", async () => {
    const bad = [3, 40, 41];
    let pending = rows(64);
    let flushes = 0;
    while (flushes < 10) {
      const { send, seen } = receiver(bad);
      const r = await postIsolating(pending, send);
      expect(seen.length).toBeLessThanOrEqual(PROBE_BUDGET);
      const done = new Set(r.accepted);
      pending = pending.filter((row) => !done.has(row));
      flushes++;
      if (pending.every((row) => bad.includes(row))) break;
    }
    // Only the refused rows are left, still pending and visible, and the good ones went out within a few flushes.
    expect(pending).toEqual(bad);
    expect(flushes).toBeLessThanOrEqual(4);
  });

  it("does not split for a failure of the delivery: one request, the whole batch failed", async () => {
    const seen: number[][] = [];
    const r = await postIsolating(rows(50), async (g) => (seen.push(g), { kind: "failed", error: "503 down" }));
    expect(seen).toHaveLength(1);
    expect(r.failed).toEqual([{ rows: rows(50), error: "503 down" }]);
    expect(r.accepted).toEqual([]);
  });

  it("stops probing once the delivery itself fails midway, and loses no row", async () => {
    let calls = 0;
    const r = await postIsolating(rows(8), async (g) => {
      calls++;
      if (calls === 1) return { kind: "refused", error: "400 bad" };
      if (calls === 2) return { kind: "accepted" };
      return { kind: "failed", error: "503 down" };
    });
    expect(calls).toBe(3);
    const all = [...r.accepted, ...r.refused.flatMap((g) => g.rows), ...r.failed.flatMap((g) => g.rows)];
    expect(all.sort((a, b) => a - b)).toEqual(rows(8));
  });

  it("attack: a receiver that refuses everything (another contract version) costs a bounded number of requests, and every row is still accounted for", async () => {
    const { send, seen } = receiver(rows(200));
    const r = await postIsolating(rows(200), send);
    expect(seen.length).toBeLessThanOrEqual(PROBE_BUDGET);
    expect(r.accepted).toEqual([]);
    const all = [...r.refused.flatMap((g) => g.rows), ...r.failed.flatMap((g) => g.rows)];
    expect(all.sort((a, b) => a - b)).toEqual(rows(200));
    // What was not reached is said to be retried, not refused.
    expect(r.failed.length).toBeGreaterThan(0);
    expect(r.failed.every((g) => g.error.includes("not tried"))).toBe(true);
  });

  it("a batch of one that is refused is reported as the refused row", async () => {
    const { send } = receiver([0]);
    const r = await postIsolating([0], send);
    expect(r.refused).toEqual([{ rows: [0], error: "400 bad" }]);
  });
});
