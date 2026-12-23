import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";

/** Archived and test records count too. */
export async function anyRecord(db: DbOrTx): Promise<boolean> {
  const [row] = await db.execute<{ any: boolean }>(
    sql`select exists (select 1 from leads) or exists (select 1 from companies) or exists (select 1 from contacts) or exists (select 1 from deals) as any`,
  );
  return row!.any;
}
