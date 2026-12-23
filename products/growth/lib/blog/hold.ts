import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { mustAsk, type Via } from "@/lib/outward/hold";

/**
 * A tool's call asks while the hold is on: the version it froze waits, and a person publishes exactly it. Taking a
 * post off the schedule, unpublishing and archiving are never held.
 */
export async function publishRight(dbx: DbOrTx, by: User, via: Via): Promise<"publish" | "ask"> {
  return (await mustAsk(dbx, by, via)) ? "ask" : "publish";
}
