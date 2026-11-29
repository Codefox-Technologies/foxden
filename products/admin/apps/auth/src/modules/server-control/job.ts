import type { DbOrTx } from "@/db/client";
import { ControlError, controlJob, forgetControlReads } from "./client";
import { logEnded } from "./log";
import { jobAdminOrigin, jobFailure } from "./readers";

export type ServerJobState =
  | { state: "running"; error: null }
  | { state: "done" | "failed"; error: string | null; origin: string | null }
  | { state: "lost" | "waiting"; error: null };

/**
 * How one server job is doing. A job that has ended says why it failed in the command's own words, and the first
 * time it is seen ended two things follow: what Admin remembered of the server's reads is dropped, and the activity
 * log gets the entry for how it ended (its id is the job's, so a second look writes nothing). Not answering is not
 * failing: the job may be restarting Admin itself (`waiting`); a service that no longer knows the job says `lost`.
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
