import { describe, expect, it } from "vitest";
import { runEvery } from "../src/jobs/every.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("runEvery", () => {
  it("runs on its interval and never twice at once", async () => {
    let running = 0;
    let most = 0;
    let runs = 0;
    const loop = runEvery(
      async () => {
        running++;
        most = Math.max(most, running);
        runs++;
        await wait(25);
        running--;
      },
      { everyMs: 5 },
    );
    await wait(80);
    await loop.stop();
    expect(most).toBe(1);
    expect(runs).toBeGreaterThanOrEqual(2);
    expect(runs).toBeLessThan(10); // ticks during a run were skipped, not queued
  });

  it("runs at once when asked, reports a throw and carries on", async () => {
    const errors: unknown[] = [];
    let runs = 0;
    const loop = runEvery(
      async () => {
        runs++;
        throw new Error(`run ${runs}`);
      },
      { everyMs: 10, immediately: true, onError: (e) => errors.push((e as Error).message) },
    );
    await wait(0);
    expect(runs).toBe(1);
    await wait(25);
    await loop.stop();
    expect(errors.length).toBe(runs);
    expect(runs).toBeGreaterThanOrEqual(2);
  });

  it("stop waits for the run in flight and allows no more", async () => {
    let finished = false;
    let runs = 0;
    const loop = runEvery(
      async () => {
        runs++;
        await wait(20);
        finished = true;
      },
      { everyMs: 1_000 },
    );
    void loop.runNow();
    await loop.stop();
    expect(finished).toBe(true);
    await loop.runNow();
    expect(runs).toBe(1);
  });
});
