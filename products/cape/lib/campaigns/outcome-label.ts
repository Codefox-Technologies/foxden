import { sql, type SQL } from "drizzle-orm";

/**
 * Stage 8b-2: a wrap-up outcome's words, as the set it was saved under names it — read from `outcome_set_versions` by the
 * set, the version and the code (every set since 0053, the built-ins included, is there). A wrap-up from before 0053 carries
 * no set id: this is NULL and the screens fall back to the built-ins' names in code (`app/calls/types.ts` `outcomeLabel`).
 */
export function outcomeLabelSql(setId: SQL, version: SQL, code: SQL): SQL {
  return sql`(SELECT o->>'label' FROM outcome_set_versions v CROSS JOIN LATERAL jsonb_array_elements(v.definition->'groups') g
    CROSS JOIN LATERAL jsonb_array_elements(g->'outcomes') o
    WHERE v.set_id = ${setId} AND v.version = ${version} AND o->>'code' = ${code} LIMIT 1)`;
}
/** The words of a `wrapup.recorded` event's outcome (`e` is the event's alias). */
export const wrapupLabelSql = (e: SQL) =>
  outcomeLabelSql(sql`${e}.payload->>'outcomeSetId'`, sql`(${e}.payload->>'outcomeSetVersion')::int`, sql`${e}.payload->>'outcome'`);
