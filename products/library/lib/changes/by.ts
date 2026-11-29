/**
 * Who a page change is by, for the changes feed (0056). A version says its own authors, channel and AI session; a
 * rename, a move, a trash or a restore changes only the page's row, so its transaction says who it is before it
 * writes, and 0056's trigger on `pages` reads it. Local to the transaction, so a pooled connection carries nothing
 * into the next one.
 *
 * The first to say it wins: an MCP tool that renames or moves a page wraps the shared function in its own
 * transaction and says `via: "mcp"` with its session first, and the function's own call (the screen's default) then
 * changes nothing. Unsaid, 0056's trigger takes `via` from who acted: an agent identity acts over MCP, a person on
 * screen. A change Library makes itself (a mirror's sync, an import) says nobody.
 */
import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";

export interface ChangeBy {
  /** The person or agent identity making the change. */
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
