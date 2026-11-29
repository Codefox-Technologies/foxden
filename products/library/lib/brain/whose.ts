/**
 * Whose a version is: the one rule for what the brain may treat as its own text. An
 * overview page's rewrite (./page/keep.ts), a call page's merge, move and forgetting (./listen/) all read it here.
 *
 * - **The brain's own:** a version written by the brain's agent alone, or the brain's own proposal a person accepted as
 *   it was: the first version of a page made from its proposed page, and a version made only of changes of its
 *   proposals, none settled with the reviewer's own text (lint's rule for the gardener's, lib/pages/lint.ts
 *   `linkProposal`). Accepting what the brain proposed, unchanged, is not a person's edit.
 * - **A person's:** every other version. One a person made from the brain's proposal with their own edit
 *   (`edited`) holds both: the proposal's passages are the brain's, the rest the reviewer's.
 *
 * Who the brain is, is `wroteAsBrain` (./identity.ts): the agent named now, or one named before in a brain run. A
 * caller that holds only the agent named now passes no earlier ids, and an earlier agent's work is then a person's.
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { wroteAsBrain } from "./identity";

/** The agent named now, and every agent the brain acted as before (`brainAgentIds`). */
export interface Brain {
  actorId: string;
  ids: ReadonlySet<string>;
}

export interface FromProposals {
  /** The versions that are the brain's own proposal, accepted as it was. */
  asProposed: Set<number>;
  /** The versions a person made from a proposal of the brain's with their own edit: the passages it proposed, null where they are gone. */
  edited: Map<number, string | null>;
}

/** The page's versions that came of the brain's proposals, and how (above). */
export async function fromBrainProposals(db: DbOrTx, pageId: string, brain: Brain): Promise<FromProposals> {
  const earlier = [...brain.ids];
  // Never NULL (a proposal with no session), so `bool_and` below counts every change.
  const brains = (t: "pr" | "pp") =>
    sql`COALESCE(${sql.raw(t)}.proposer_id = ${brain.actorId} OR (${sql.raw(t)}.proposer_id = ANY(${sql`ARRAY[${sql.join(earlier.map((id) => sql`${id}`), sql`, `)}]::text[]`}) AND ${sql.raw(t)}.mcp_session_id LIKE 'brn\\_%'), false)`;
  const out: FromProposals = { asProposed: new Set(), edited: new Map() };
  const madeFrom = (await db.execute(sql`SELECT 1 FROM page_proposals pp WHERE pp.page_id = ${pageId} AND pp.status = 'accepted' AND ${brains("pp")} LIMIT 1`)) as unknown as unknown[];
  if (madeFrom.length) out.asProposed.add(1);
  const rows = (await db.execute(sql`
    SELECT pc.applied_version AS n, bool_and(${brains("pr")}) AS brain, bool_or(${brains("pr")}) AS some, bool_or(pc.resolution = 'edit') AS edited,
           string_agg(pc.proposed_markdown, E'\n') AS proposed, bool_or(pc.proposed_markdown IS NULL AND pc.base_markdown IS NULL) AS gone
      FROM proposal_changes pc JOIN proposals pr ON pr.id = pc.proposal_id
     WHERE pr.page_id = ${pageId} AND pc.applied_version IS NOT NULL
     GROUP BY pc.applied_version`)) as unknown as Array<{ n: number; brain: boolean; some: boolean; edited: boolean | null; proposed: string | null; gone: boolean }>;
  for (const r of rows) {
    if (r.brain && !r.edited) out.asProposed.add(Number(r.n));
    else if (r.some) out.edited.set(Number(r.n), r.gone ? null : (r.proposed ?? ""));
  }
  return out;
}

/** Whether a version is the brain's own (above): its agent alone wrote it, or it is the brain's proposal accepted as it was. */
export function brainsOwn(v: { number: number; authorIds: string[] }, from: FromProposals, brain: Brain, session?: string | null): boolean {
  return from.asProposed.has(v.number) || (v.authorIds.length > 0 && v.authorIds.every((a) => wroteAsBrain(brain, a, session)));
}
