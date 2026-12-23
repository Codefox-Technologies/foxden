import { getDb } from "@/lib/db/client";
import type { AreaJob } from "@/lib/jobs/area";
import { enqueueSuiteEventsFlushOnBoot, runSuiteEventsFlush } from "./producer";

export const suiteEventsJobs: readonly AreaJob[] = [{ kind: "suite_events.flush", run: async (_payload, job) => runSuiteEventsFlush(getDb(), job.id), boot: (db) => enqueueSuiteEventsFlushOnBoot(db) }];
