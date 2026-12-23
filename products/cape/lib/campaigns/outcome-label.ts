import { sql, type SQL } from "drizzle-orm";

/**
 * A wrap-up outcome's words, as the set and version it was saved under name it. NULL for a wrap-up with no set id: the screens fall
 * back to the built-ins' names in code (`app/calls/types.ts` `outcomeLabel`).
 */
export function outcomeLabelSql(setId: SQL, version: SQL, code: SQL): SQL {
  return sql`(SELECT o->>'label' FROM outcome_set_versions v CROSS JOIN LATERAL jsonb_array_elements(v.definition->'groups') g
    CROSS JOIN LATERAL jsonb_array_elements(g->'outcomes') o
    WHERE v.set_id = ${setId} AND v.version = ${version} AND o->>'code' = ${code} LIMIT 1)`;
}
export const wrapupLabelSql = (e: SQL) =>
  outcomeLabelSql(sql`${e}.payload->>'outcomeSetId'`, sql`(${e}.payload->>'outcomeSetVersion')::int`, sql`${e}.payload->>'outcome'`);
