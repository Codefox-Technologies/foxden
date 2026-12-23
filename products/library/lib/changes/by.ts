/**
 * Who a page change is by, for the changes feed. A rename, a move, a trash or a restore changes only the
 * page's row, so its transaction says who it is before it writes, and the trigger on `pages` reads it.
 * Local to the transaction, so a pooled connection carries nothing over. The first to say it wins, so an
 * MCP tool says `via: "mcp"` before calling the shared function. Unsaid, the trigger takes `via` from who
 * acted. A change Library makes itself says nobody.
 */
import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";

export interface ChangeBy {
  id: string;
  /** How: `mcp` over MCP, `editor` on screen; left out, it is read from who acted. */
  via?: "editor" | "mcp";
  /** The AI session an MCP change is in. */
  session?: string | null;
}

export async function changeBy(tx: Tx, by: ChangeBy): Promise<void> {
  await tx.execute(sql`
    SELECT set_config('library.change_by', ${by.id}, true),
           set_config('library.change_via', ${by.via ?? ""}, true),
           set_config('library.change_session', ${by.session ?? ""}, true)
     WHERE coalesce(current_setting('library.change_by', true), '') = ''`);
}
