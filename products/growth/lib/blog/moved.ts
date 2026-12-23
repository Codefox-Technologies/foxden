import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";

/**
 * The addresses the blog left that still answer with a 301: not the blog's address again, and no page on it yet. Held
 * ten seconds, since the host gate asks for every request.
 */
const TABLE_MS = 10_000;
let table: { at: number; ids: Set<string> } | null = null;

export function forgetBlogMoves(): void {
  table = null;
}

export async function blogLeftDomain(id: string, db: Db = getDb()): Promise<boolean> {
  if (!table || Date.now() - table.at >= TABLE_MS) {
    const rows = (await db.execute(sql`
      SELECT d AS id FROM blog b, unnest(b.previous_domain_ids) AS d
      WHERE d IS DISTINCT FROM b.domain_id AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.domain_id = d AND p.archived_at IS NULL)`)) as unknown as Array<{ id: string }>;
    table = { at: Date.now(), ids: new Set([...rows].map((r) => r.id)) };
  }
  return table.ids.has(id);
}
