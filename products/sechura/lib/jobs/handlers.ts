import { createJobRegistry } from "@codefox/shared/jobs/worker.ts";
import type { JobRow } from "@codefox/shared/jobs/outbox.ts";
import { getDb } from "@/lib/db/client";
import { gaveUp, type JobKind } from "./service";

/** Handlers run outside any DB transaction (each opens its own). */
const registry = createJobRegistry<JobKind>();
export const { registerHandler } = registry;

/** One that fails on its last try leaves nothing on screen still running (`gaveUp`). */
export async function dispatchJob(job: JobRow): Promise<void> {
  try {
    await registry.dispatchJob(job);
  } catch (e) {
    if (job.attempts >= job.maxAttempts) await gaveUp(getDb(), job);
    throw e;
  }
}
