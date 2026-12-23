import { createJobRegistry } from "@codefox/shared/jobs/worker.ts";
import type { JobKind } from "./service";

/** Handlers run in the worker, outside any database transaction. */
export const { registerHandler, dispatchJob } = createJobRegistry<JobKind>();
