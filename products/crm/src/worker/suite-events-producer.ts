import { env, features } from "@/config/env";
import { db } from "@/db/client";
import {
  markSuiteEventsPosted,
  pruneSuiteEvents,
  readPendingSuiteEvents,
  recordSuiteEventFailure,
} from "@/modules/suite-events/service";
import { createSuiteEventProducer } from "@codefox/shared/contracts/suite-events-client";
import { sleep } from "./sleep";

/**
 * The producer half of the suite event feed: a 60s loop that flushes the
 * `suite_event_outbox` to Admin's `/api/events` and prunes what was posted
 * more than a day ago. Idle without `ADMIN_ORIGIN` + `CODEFOX_AUTH_FEED_SECRET`
 * (the same gate as the MCP audit rail, whose loop this follows). Started by
 * `worker/index.ts` in its own loop, so a slow Admin cannot back the job
 * dispatcher up.
 */

const TICK_MS = 60_000;

export async function startSuiteEventsProducer(signal: AbortSignal): Promise<void> {
  if (!features.mcpAuditRail()) {
    console.log("[suite-events] ADMIN_ORIGIN or CODEFOX_AUTH_FEED_SECRET unset, event feed idle");
    return;
  }

  const e = env();
  const adminOrigin = e.ADMIN_ORIGIN!;
  const producer = createSuiteEventProducer({
    adminOrigin,
    secret: e.CODEFOX_AUTH_FEED_SECRET!,
    app: "fennec",
    store: {
      readPending: (limit) => readPendingSuiteEvents(db, limit),
      markPosted: (ids) => markSuiteEventsPosted(db, ids),
      recordFailure: (ids, error) => recordSuiteEventFailure(db, ids, error),
    },
  });

  console.log(`[suite-events] event feed active, admin=${adminOrigin}, interval=${TICK_MS}ms`);

  while (!signal.aborted) {
    try {
      const result = await producer.flush();
      if (!result.ok) console.warn(`[suite-events] flush: ${result.error}`);
      else if (result.posted > 0) console.log(`[suite-events] posted ${result.posted} event(s)`);
      await pruneSuiteEvents(db);
    } catch (err) {
      console.error("[suite-events] tick error:", err);
    }
    await sleep(TICK_MS, signal);
  }
  console.log("[suite-events] stopped");
}
