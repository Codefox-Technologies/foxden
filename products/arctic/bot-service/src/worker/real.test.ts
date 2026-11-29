import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "playwright";
import { config } from "../config.js";
import {
  FINALIZE_RECORDER_MS,
  FINAL_DRAIN_MS,
  LANE_STOP_MS,
  autoLeaveWatcher,
} from "./real.js";
import { type JoinModule } from "./join/index.js";

/**
 * The watcher's only presence input is `participantCount()`. On the 2026-08-14
 * live call the pill was unreadable for the entire meeting, the timer never
 * armed, and nothing in the logs said so — the bot sat alone for 12 minutes
 * until Google ejected it. These tests pin the instrumentation that makes the
 * next occurrence diagnosable, and the leave itself loggable.
 */
describe("autoLeaveWatcher", () => {
  const fakePage = (): Page => ({ isClosed: () => false }) as unknown as Page;

  /** A module whose pill returns each value in turn, then holds the last. */
  const moduleWithPillReads = (reads: Array<number | null>): JoinModule => {
    let i = 0;
    return {
      participantCount: async () =>
        reads[Math.min(i++, reads.length - 1)] ?? null,
    } as unknown as JoinModule;
  };

  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    log = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    log.mockRestore();
  });

  const loggedLines = (): string[] => log.mock.calls.map((c: unknown[]) => String(c[0]));

  it("logs the pill read when the value changes, not on every poll", async () => {
    const ctrl = new AbortController();
    const stop = vi.fn(() => ctrl.abort());
    const done = autoLeaveWatcher(
      fakePage(),
      moduleWithPillReads([3, 3, 3, null]),
      ctrl.signal,
      stop,
    );
    // 4 polls at 5s cadence: 3, 3, 3, null → exactly two change-logs.
    await vi.advanceTimersByTimeAsync(16_000);
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await done;

    const pillLines = loggedLines().filter((l) =>
      l.includes("participantCount="),
    );
    expect(pillLines.filter((l) => l.includes("participantCount=3"))).toHaveLength(1);
    expect(
      pillLines.filter((l) => l.includes("participantCount=unknown")),
    ).toHaveLength(1);
    expect(pillLines).toHaveLength(2);
    expect(stop).not.toHaveBeenCalled();
  });

  it("leaves — and says so — once the bot has been alone past the grace period", async () => {
    const ctrl = new AbortController();
    const stop = vi.fn(() => ctrl.abort());
    const done = autoLeaveWatcher(
      fakePage(),
      moduleWithPillReads([2, 1]),
      ctrl.signal,
      stop,
    );
    // Someone else was in the call, so the short grace applies. A little past
    // it of confirmed-solo polls crosses it.
    await vi.advanceTimersByTimeAsync((config.leaveWhenAloneSec + 15) * 1000);
    await done;

    expect(stop).toHaveBeenCalledWith("alone");
    expect(
      loggedLines().some((l) => l.includes("reason=alone") && l.includes("leaving")),
    ).toBe(true);
  });

  it("waits the no-one-joined grace while nobody else has been seen", async () => {
    const ctrl = new AbortController();
    const stop = vi.fn(() => ctrl.abort());
    const done = autoLeaveWatcher(
      fakePage(),
      moduleWithPillReads([1]),
      ctrl.signal,
      stop,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(config.leaveWhenNoOneJoinedSec * 1000);
    await done;

    expect(stop).toHaveBeenCalledWith("no_one_joined");
    expect(
      loggedLines().some((l) => l.includes("reason=no_one_joined") && l.includes("leaving")),
    ).toBe(true);
  });

  it("once someone has been in, leaves about the short grace after the last one goes", async () => {
    // Reads at the 5 s cadence: alone at 0 and 5 s, two people at 10 and 15 s,
    // alone again from 20 s on. The clock starts at 20 s.
    const ctrl = new AbortController();
    const stop = vi.fn(() => ctrl.abort());
    const done = autoLeaveWatcher(
      fakePage(),
      moduleWithPillReads([1, 1, 2, 2, 1]),
      ctrl.signal,
      stop,
    );
    await vi.advanceTimersByTimeAsync(20_000 + config.leaveWhenAloneSec * 1000);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(stop).toHaveBeenCalled();
    expect(loggedLines().some((l) => l.includes("reason=alone"))).toBe(true);
  });

  it("an UNKNOWN read restarts the no-one-joined clock too", async () => {
    // Alone for 850 s, one unreadable poll, then alone again from 855 s: the
    // grace counts from 855 s, not from 0.
    const reads: Array<number | null> = [...Array(170).fill(1), null, 1];
    const ctrl = new AbortController();
    const stop = vi.fn(() => ctrl.abort());
    const done = autoLeaveWatcher(
      fakePage(),
      moduleWithPillReads(reads),
      ctrl.signal,
      stop,
    );
    await vi.advanceTimersByTimeAsync(1_000_000);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(800_000);
    await done;
    expect(stop).toHaveBeenCalled();
  });

  it("tells the caller the call ended when the platform's end screen shows", async () => {
    const ctrl = new AbortController();
    const stop = vi.fn(() => ctrl.abort());
    const mod = {
      callEnded: async () => true,
      participantCount: async () => 3,
    } as unknown as JoinModule;
    await autoLeaveWatcher(fakePage(), mod, ctrl.signal, stop);

    expect(stop).toHaveBeenCalledWith("call_ended");
  });

  it("tells the caller the page was lost when it closed under the bot", async () => {
    const ctrl = new AbortController();
    const stop = vi.fn(() => ctrl.abort());
    const closed = { isClosed: () => true } as unknown as Page;
    await autoLeaveWatcher(closed, moduleWithPillReads([3]), ctrl.signal, stop);

    expect(stop).toHaveBeenCalledWith("page_lost");
  });

  it("tells the caller once when the first person arrives after the bot was alone", async () => {
    const ctrl = new AbortController();
    const arrived = vi.fn();
    const done = autoLeaveWatcher(
      fakePage(),
      moduleWithPillReads([1, 1, 2, 1, 3]),
      ctrl.signal,
      vi.fn(),
      arrived,
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(arrived).toHaveBeenCalledTimes(1);
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
  });

  it("stays quiet about arrivals when others were there from the first read", async () => {
    const ctrl = new AbortController();
    const arrived = vi.fn();
    const done = autoLeaveWatcher(
      fakePage(),
      moduleWithPillReads([2, 1, 2]),
      ctrl.signal,
      vi.fn(),
      arrived,
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(arrived).not.toHaveBeenCalled();
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
  });

  it("a solo streak broken by UNKNOWN re-confirms from scratch", async () => {
    // The other half of the a9a0945 safety rule: an unreadable stretch resets
    // BOTH the confirmation count and the clock. Without the reset, the first
    // solo read after a long unknown span would leave immediately off a stale
    // aloneSince. Reads at the 5s cadence: 1, 1, then 30x unknown (150s — past
    // the grace period), then solo again. The leading 2 puts someone else in
    // the call first, so the short grace applies.
    const reads: Array<number | null> = [2, 1, 1, ...Array(30).fill(null), 1];
    const ctrl = new AbortController();
    const stop = vi.fn(() => ctrl.abort());
    const done = autoLeaveWatcher(
      fakePage(),
      moduleWithPillReads(reads),
      ctrl.signal,
      stop,
    );
    // Through the unknown span plus ~20s of fresh solo reads: still short of
    // a FRESH grace period, so a leave here could only come from stale state.
    await vi.advanceTimersByTimeAsync(180_000);
    expect(stop).not.toHaveBeenCalled();
    // The fresh streak then completes and leaves for real.
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(stop).toHaveBeenCalled();
  });

  it("never arms while the pill is unreadable (UNKNOWN is not alone)", async () => {
    const ctrl = new AbortController();
    const stop = vi.fn(() => ctrl.abort());
    const done = autoLeaveWatcher(
      fakePage(),
      moduleWithPillReads([null]),
      ctrl.signal,
      stop,
    );
    await vi.advanceTimersByTimeAsync((config.leaveWhenNoOneJoinedSec + 100) * 1000);
    expect(stop).not.toHaveBeenCalled();
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
  });
});

describe("end-of-call transcript drain", () => {
  it("outlasts the final flush's own bounds, so teardown never deletes chunks the loop is still reading", () => {
    // Recorder finalize + lane stop run inside the drain, then the last chunk
    // goes through STT, and one request may run to its own timeout before it
    // gives up (stt/http.ts, AbortSignal.timeout(120_000)). Read from the
    // source so raising that timeout fails here instead of losing lines.
    const http = readFileSync(new URL("./stt/http.ts", import.meta.url), "utf8");
    const sttTimeout = http.match(/AbortSignal\.timeout\(([\d_]+)\)/)?.[1];
    expect(sttTimeout, "stt/http.ts no longer bounds a request with AbortSignal.timeout").toBeDefined();
    const sttRequestMs = Number(sttTimeout!.replace(/_/g, ""));
    expect(FINAL_DRAIN_MS).toBeGreaterThanOrEqual(FINALIZE_RECORDER_MS + LANE_STOP_MS + sttRequestMs);
  });
});
