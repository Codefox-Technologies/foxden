import { createJobRegistry } from "@codefox/shared/jobs/worker.ts";
import type { JobKind } from "./service";

/**
 * Job-kind → handler registry. Handlers are registered by the modules
 * that own them (email, seal, webhooks, …) and run in the worker,
 * outside any DB transaction.
 */
export const { registerHandler, dispatchJob } = createJobRegistry<JobKind>();
