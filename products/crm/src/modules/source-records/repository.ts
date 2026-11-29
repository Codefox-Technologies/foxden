import { and, desc, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { activities, leads } from "@/db/schema";
import type { SourceActivity, SourceRecordsRepo } from "./service";

/** The finds' reads, over the database. */
export function sourceRecordsRepo(db: DbOrTx): SourceRecordsRepo {
  return {
    async latestActivity({ key, id, source }) {
      // `key` is one of two literals from the type, never a caller's string; inlined because a bound
      // parameter leaves `jsonb ->> unknown` ambiguous between the text and integer operators.
      const rows = await db
        .select({
          dealId: activities.dealId,
          contactId: activities.contactId,
          subjectType: activities.subjectType,
          subjectId: activities.subjectId,
          payload: activities.payload,
        })
        .from(activities)
        .where(
          and(
            sql`${activities.payload}->>${sql.raw(`'${key}'`)} = ${id}`,
            source ? sql`${activities.payload}->>'source' = ${source}` : undefined,
          ),
        )
        .orderBy(desc(activities.occurredAt))
        .limit(1);
      return (rows[0] as SourceActivity | undefined) ?? null;
    },
    async existingLeadIds(ids) {
      if (ids.length === 0) return new Set();
      const rows = await db.select({ id: leads.id }).from(leads).where(inArray(leads.id, [...ids]));
      return new Set(rows.map((r) => r.id));
    },
  };
}

