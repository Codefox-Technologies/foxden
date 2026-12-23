import { runDueDigests } from "@/lib/core/digest/digest";
import { defineRecurring } from "./recurring";

export const HOUR_MS = 3_600_000;

/** A worker that was down catches up with one run; periods already claimed are skipped. */
defineRecurring({
  kind: "digest.run",
  everyMs: HOUR_MS,
  run: async () => { await runDueDigests(new Date()); },
});
