import { sql, type SQL } from "drizzle-orm";
import type { Id } from "@/lib/core/types";

/**
 * One SQL test for a query that can't take marks.ts' read: the value carries an AI mark that no evaluated
 * model wrote and no person has edited since. Must stay the same rule as `aiMarksOf` and
 * `aiValuesBlankForClients`. A leaf on purpose: the query compiler imports it.
 */
export function unreviewedAiMark(recordId: SQL, fieldId: Id): SQL {
  return sql`EXISTS (
    SELECT 1 FROM ai_value_mark m WHERE m.record_id = ${recordId} AND m.field_id = ${fieldId} AND NOT m.evaluated
      AND NOT EXISTS (
        SELECT 1 FROM record_event_field ef JOIN record_event e ON e.id = ef.event_id
        WHERE ef.field_id = m.field_id AND ef.event_id > m.event_id AND e.record_id = m.record_id
          AND e.principal_kind IN ('member', 'guest', 'client')))`;
}
