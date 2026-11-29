import { sql } from "drizzle-orm";
import { LEGACY_MAX_CALL_SECONDS } from "./limits";

/**
 * Plan 03 P2: an outbound call that never connected its agent to a person (never answered, or answered with no agent
 * in the room) gets no wrap-up — the console shows a result card instead. So it never holds an agent "in wrap-up":
 * not for a queued forced offline (`agentBusySql`), not on the lead's Team screen (`lib/lead/agents.ts`).
 */
export const noWrapUpSql = (interactionId: unknown) => sql`EXISTS (SELECT 1 FROM outbound_attempts nw WHERE nw.interaction_id = ${interactionId}
  AND (nw.answered_at IS NULL OR nw.result_detail = 'answered-without-agent'))`;

/**
 * 0081: whether an attempt with no final status may still be live at `at` — younger than its own time limit (the old
 * fixed 2 h for an attempt dialled before 0081) plus `slackSeconds` (the join, the dispatch, the ring and the clean-up).
 * Older than that, the provider has ended it whatever we heard. `a` is the `outbound_attempts` alias.
 */
export const attemptMayBeLiveSql = (a: string, at: unknown, slackSeconds: number) => sql`(${sql.raw(a)}.created_at
  + (COALESCE(${sql.raw(a)}.max_seconds, ${LEGACY_MAX_CALL_SECONDS}) + ${slackSeconds}) * interval '1 second' > ${at})`;
