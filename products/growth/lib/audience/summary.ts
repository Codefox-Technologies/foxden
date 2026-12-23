import { desc, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { imports } from "@/lib/db/schema";
import { importName } from "./imports";
import { suppressionCounts } from "./suppressions";

/** Not archived. */
export async function contactCount(dbx: DbOrTx): Promise<number> {
  const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM contacts WHERE archived_at IS NULL`)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}

export async function audienceSummary(dbx: DbOrTx) {
  const [counted] = (await dbx.execute(sql`
    SELECT
      (SELECT count(*)::int FROM contacts WHERE archived_at IS NULL) AS contacts,
      (SELECT count(DISTINCT s.contact_id)::int FROM subscriptions s JOIN contacts c ON c.id = s.contact_id
        JOIN topics t ON t.id = s.topic_id
        WHERE s.state = 'subscribed' AND c.archived_at IS NULL AND t.archived_at IS NULL) AS subscribed`)) as unknown as Array<{ contacts: number; subscribed: number }>;
  const [last] = await dbx.select().from(imports).where(ne(imports.state, "draft")).orderBy(desc(imports.createdAt)).limit(1);
  return {
    contacts: counted?.contacts ?? 0,
    subscribed: counted?.subscribed ?? 0,
    doNotMail: (await suppressionCounts(dbx)).total,
    lastImport: last
      ? { id: last.id, name: importName(last), state: last.state, rows: last.totalRows, added: last.added, at: last.finishedAt ?? last.createdAt }
      : null,
  };
}
