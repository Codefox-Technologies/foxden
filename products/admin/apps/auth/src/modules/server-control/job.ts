import type { DbOrTx } from "@/db/client";
import { ControlError, controlJob, forgetControlReads } from "./client";
import { logEnded } from "./log";
import { jobAdminOrigin, jobFailure } from "./readers";

type ServerJobState =
  | { state: "running"; error: null }
  | { state: "done" | "failed"; error: string | null; origin: string | null }
  | { state: "lost" | "waiting"; error: null };

/**
 * The first time a job is seen ended, what Admin remembered of the server's reads is dropped and the activity
 * log gets its entry (its id is the job's, so a second look writes nothing). `waiting`: no answer, which is
 * not a failure, since the job may be restarting Admin itself. `lost`: the service no longer knows the job.
 */
export async function followServerJob(db: DbOrTx, id: string, name: (product: string) => string): Promise<ServerJobState> {
  try {
    const job = await controlJob(id);
    if (job.state === "running") return { state: "running", error: null };
    const error = job.state === "failed" ? (jobFailure(job.result, name) ?? "The server could not finish it, and did not say why.") : null;
    forgetControlReads();
    // The log is a record of what happened, never a reason to say the job failed.
    await logEnded(db, id, job.state, error).catch(() => undefined);
    return { state: job.state, error, origin: jobAdminOrigin(job.result) };
  } catch (error) {
    return { state: error instanceof ControlError && error.kind === "refused" ? "lost" : "waiting", error: null };
  }
}
