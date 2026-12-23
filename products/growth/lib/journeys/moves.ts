import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { emailSteps, findStep, stepsAfter, type JourneyDefinition } from "./definition";

/**
 * Someone at a step the new path keeps, with the same kind, moves unless that would make them miss an email they were
 * due and the new path still has (it now sits above them): those finish on the path they started. An email someone
 * already had is never sent to them again wherever it now sits, by the email's own id across versions.
 */


const emailsAfter = (def: JourneyDefinition, stepId: string) => new Set(stepsAfter(def, stepId).filter((s) => s.kind === "email").map((s) => s.id));

export function canMove(from: JourneyDefinition, to: JourneyDefinition, stepId: string, had: ReadonlySet<string>): boolean {
  const was = findStep(from, stepId);
  const now = findStep(to, stepId);
  if (!was || !now || was.kind !== now.kind) return false;
  const still = new Set(emailSteps(to).map((e) => e.id));
  const ahead = emailsAfter(to, stepId);
  for (const id of emailsAfter(from, stepId)) if (!had.has(id) && still.has(id) && !ahead.has(id)) return false;
  return true;
}

export interface Placed {
  ids: string[];
  versionId: string;
  stepId: string;
  had: Set<string>;
}

export async function placed(dbx: DbOrTx, journeyId: string): Promise<Placed[]> {
  const rows = (await dbx.execute(sql`
    SELECT e.id, e.version_id, e.step_id,
      coalesce(string_agg(r.step_id, ',' ORDER BY r.step_id) FILTER (WHERE r.kind = 'email'), '') AS had
    FROM journey_enrolments e LEFT JOIN journey_step_runs r ON r.enrolment_id = e.id
    WHERE e.journey_id = ${journeyId} AND e.state = 'active' AND e.step_id IS NOT NULL
    GROUP BY e.id, e.version_id, e.step_id`)) as unknown as Array<{ id: string; version_id: string; step_id: string; had: string }>;
  const groups = new Map<string, Placed>();
  for (const r of rows) {
    const key = `${r.version_id}|${r.step_id}|${r.had}`;
    const g = groups.get(key) ?? { ids: [], versionId: r.version_id, stepId: r.step_id, had: new Set(r.had ? r.had.split(",") : []) };
    g.ids.push(r.id);
    groups.set(key, g);
  }
  return [...groups.values()];
}

export function split(groups: readonly Placed[], versions: ReadonlyMap<string, JourneyDefinition>, to: JourneyDefinition): { move: Placed[]; stay: Placed[] } {
  const move: Placed[] = [];
  const stay: Placed[] = [];
  for (const g of groups) {
    const from = versions.get(g.versionId);
    (from && canMove(from, to, g.stepId, g.had) ? move : stay).push(g);
  }
  return { move, stay };
}

export const people = (groups: readonly Placed[]) => groups.reduce((n, g) => n + g.ids.length, 0);
