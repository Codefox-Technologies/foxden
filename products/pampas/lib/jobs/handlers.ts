import { createJobRegistry } from "@codefox/shared/jobs/worker.ts";
import type { JobKind } from "./service";

/**
 * Job-kind → handler registry. Handlers are registered by `./register.ts`
 * and run in the worker, outside any DB transaction.
 */
export const { registerHandler, dispatchJob } = createJobRegistry<JobKind>();
