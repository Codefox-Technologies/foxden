import { logError } from "@/lib/ops/log";
import { withReadSnapshot } from "@/lib/db/tx";
import { defineRecurring } from "@/lib/jobs/recurring";
import { dueRuleIds, fireRule } from "./rules";
import { sweepAllWatches } from "./time-triggers";

/**
 * Each rule and each watch commits on its own, so one bad rule can't hold the others back. SLA timers are
 * not here: they are one delayed `sla.timer` job each.
 */
export const CALENDAR_TICK_MS = 60_000;

export async function calendarTick(now: Date = new Date()): Promise<{ occurrences: number; emissions: number }> {
  let occurrences = 0;
  for (const id of await withReadSnapshot((tx) => dueRuleIds(tx, now))) {
    try {
      occurrences += await fireRule(id, now);
    } catch (error) {
      logError(`calendar.tick recurrence ${id}`, error);
    }
  }
  const emissions = await sweepAllWatches(now);
  return { occurrences, emissions };
}

defineRecurring({
  kind: "calendar.tick",
  everyMs: CALENDAR_TICK_MS,
  run: async () => {
    await calendarTick();
  },
});
