import type postgres from "postgres";
import { pgClient } from "@/lib/db/client";
import { rotateStreamIncarnation } from "@/lib/live/dispatcher";

/**
 * Every outstanding cursor gets `resync`. Run with the maintenance fence up (the updater's restore hook):
 * nothing is writing, so no in-flight event can land below the new floor. Returns the workspaces rotated.
 */
export async function rotateAllStreams(sql: postgres.Sql = pgClient()): Promise<string[]> {
  const workspaces = await sql<Array<{ id: string }>>`SELECT id FROM workspace ORDER BY id`;
  for (const w of workspaces) await rotateStreamIncarnation(w.id, sql);
  return workspaces.map((w) => w.id);
}
