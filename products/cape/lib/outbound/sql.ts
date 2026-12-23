import { sql } from "drizzle-orm";
import { LEGACY_MAX_CALL_SECONDS } from "./limits";

/**
 * An outbound call that never connected its agent to a person gets no wrap-up, so it must never hold an agent "in
 * wrap-up".
 */
export const noWrapUpSql = (interactionId: unknown) => sql`EXISTS (SELECT 1 FROM outbound_attempts nw WHERE nw.interaction_id = ${interactionId}
  AND (nw.answered_at IS NULL OR nw.result_detail = 'answered-without-agent'))`;

/**
 * Older than its own time limit plus `slackSeconds`, the provider has ended it whatever we heard. `a` is the
 * `outbound_attempts` alias.
 */
export const attemptMayBeLiveSql = (a: string, at: unknown, slackSeconds: number) => sql`(${sql.raw(a)}.created_at
  + (COALESCE(${sql.raw(a)}.max_seconds, ${LEGACY_MAX_CALL_SECONDS}) + ${slackSeconds}) * interval '1 second' > ${at})`;
