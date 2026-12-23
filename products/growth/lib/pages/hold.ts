import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { mustAsk, type Via } from "@/lib/outward/hold";

/**
 * On a screen, anyone who can use Growth. A tool's call asks instead while the hold is on, and a person publishes
 * exactly what it asked for. Taking a page off the web is never held.
 */
export async function publishRight(dbx: DbOrTx, by: User, via: Via): Promise<"publish" | "ask"> {
  return (await mustAsk(dbx, by, via)) ? "ask" : "publish";
}
