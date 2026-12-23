import { sql } from "drizzle-orm";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";

/**
 * Shared by the change-set guard (publish.ts `liveRunIssues`) and by configuration that lives outside
 * change sets: SLA policies and document templates.
 */
export interface Holder { key: string; versions: number[]; runs: number }

/** Aliases in `where`: r, v, a. */
export function liveHolders(tx: Tx, where: ReturnType<typeof sql>): Promise<Holder[]> {
  return rows<Holder>(tx, sql`
    SELECT a.key, array_agg(DISTINCT r.version ORDER BY r.version) AS versions, count(*)::int AS runs
    FROM automation_run r
    JOIN automation_version v ON v.automation_id = r.automation_id AND v.version = r.version
    JOIN automation a ON a.id = r.automation_id
    WHERE r.state IN ('running','waiting') AND ${where}
    GROUP BY a.key ORDER BY a.key`);
}

export const holderText = (h: Holder): string =>
  `${h.runs} running or waiting run${h.runs === 1 ? "" : "s"} of automation "${h.key}" (version${h.versions.length === 1 ? "" : "s"} ${h.versions.join(", ")})`;

/**
 * A live run whose version names it would fail at that step. Cancel the runs first
 * (`cancel_automation_runs`).
 */
export async function assertNoLiveRunsUse(tx: Tx, ws: Id, kind: "slaPolicies" | "documentTemplates", id: Id, what: string): Promise<void> {
  const hits = await liveHolders(tx, sql`a.workspace_id = ${ws} AND (v.refs->${kind}) @> jsonb_build_array(${id}::text)`);
  if (!hits.length) return;
  throw new DomainError("validation",
    `${hits.map(holderText).join("; ")} use${hits.length === 1 && hits[0]!.runs === 1 ? "s" : ""} ${what}. Cancel those runs (cancel_automation_runs) first.`,
    { reason: "dependent_runs", automations: hits.map((h) => h.key) });
}
