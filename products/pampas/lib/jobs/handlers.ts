import { createJobRegistry } from "@codefox/shared/jobs/worker.ts";
import type { JobKind } from "./service";

export const { registerHandler, dispatchJob } = createJobRegistry<JobKind>();
