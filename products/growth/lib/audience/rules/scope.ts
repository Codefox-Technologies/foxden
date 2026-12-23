import { eq, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { DbOrTx } from "@/lib/db/client";
import { segments } from "@/lib/db/schema";
import { compileRules, readRules } from "./tree";
import { SEGMENT_REFUSE } from "./words";

export type SegmentRow = typeof segments.$inferSelect;

/** Everything that reads a segment reads it through this. A live segment's rules are compiled afresh each time. */
export function scopeOf(row: Pick<SegmentRow, "id" | "kind" | "rules">, opts: { now?: Date } = {}): SQL | Refused {
  if (row.kind === "frozen") return sql`EXISTS (SELECT 1 FROM segment_members sm WHERE sm.segment_id = ${row.id} AND sm.contact_id = c.id)`;
  const read = readRules(row.rules);
  if ("error" in read) return { error: SEGMENT_REFUSE.unreadable };
  return compileRules(read.rules, opts);
}

export async function segmentScope(dbx: DbOrTx, id: string, opts: { now?: Date } = {}): Promise<{ row: SegmentRow; where: SQL } | Refused> {
  const [row] = await dbx.select().from(segments).where(eq(segments.id, id)).limit(1);
  if (!row) return { error: SEGMENT_REFUSE.notFound };
  const where = scopeOf(row, opts);
  if ("error" in where) return where;
  return { row, where };
}
