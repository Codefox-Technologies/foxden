import { sql } from "drizzle-orm";
import type { MonthFigures } from "@codefox/shared/contracts/month.ts";
import type { DbOrTx } from "@/lib/db/client";

/** Sent, unfinished and unexpired; test documents and the archive are left out. */
export async function documentsMonth(dbx: DbOrTx): Promise<MonthFigures> {
  const [row] = (await dbx.execute(sql`
    SELECT count(*)::int AS n FROM documents
    WHERE kind = 'document' AND sent_at IS NOT NULL AND completed_at IS NULL AND declined_at IS NULL AND voided_at IS NULL
      AND deleted_at IS NULL AND archived_at IS NULL AND NOT test_mode AND (expires_at IS NULL OR expires_at > now())`)) as unknown as Array<{ n: number }>;
  return { out_for_signature: { now: { count: row!.n } } };
}
