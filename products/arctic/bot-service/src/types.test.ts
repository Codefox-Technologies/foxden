import { describe, expect, it } from "vitest";
import { TERMINAL_STATUSES, isActive } from "./types.js";
import type { WorkerStatus } from "./types.js";

/**
 * `isActive` is the one definition of "this meeting is still running" — the
 * maxConcurrent admission gate, /health's `active` count, the Connect flow's
 * refusal and the camera-beat fan-out all read it, so a status that drifts to
 * the wrong side of it leaks a concurrency slot or blocks a re-auth.
 */
describe("isActive", () => {
  const ALL: WorkerStatus[] = [
    "joining",
    "waiting_admission",
    "in_call",
    "recording",
    "done",
    "failed",
  ];

  it("counts every non-terminal status, and only those", () => {
    for (const status of ALL) {
      expect(isActive({ status }), status).toBe(!TERMINAL_STATUSES.has(status));
    }
    expect(ALL.filter((s) => isActive({ status: s }))).toEqual([
      "joining",
      "waiting_admission",
      "in_call",
      "recording",
    ]);
  });

  it("treats exactly done and failed as terminal", () => {
    expect([...TERMINAL_STATUSES].sort()).toEqual(["done", "failed"]);
  });
});
