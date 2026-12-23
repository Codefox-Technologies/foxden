import { createJobRegistry } from "@codefox/shared/jobs/worker.ts";
import type { JobKind } from "./service";

/**
 * Job kind to handler. Handlers are registered from the worker's boot, never at import time, and run outside any
 * database transaction.
 */
export const { registerHandler, dispatchJob } = createJobRegistry<JobKind>();
