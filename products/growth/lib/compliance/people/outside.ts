import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

const DESTINATION_KIND_WORDS = { slack: "Slack", teams: "Teams", webhook: "webhook" } as const;

/**
 * A person's copies posted to the company's own tools, one line per destination. Growth keeps a posted message's body
 * only while it waits, so it counts them; the copies are the tools'.
 */
export async function postedTo(dbx: DbOrTx, where: SQL, what: (n: number) => string): Promise<string[]> {
  const rows = (await dbx.execute(sql`
    SELECT d.name, d.kind, count(*)::int AS n, min(p.finished_at) AS first, max(p.finished_at) AS last
    FROM destination_posts p JOIN destinations d ON d.id = p.destination_id
    WHERE p.state = 'posted' AND ${where}
    GROUP BY d.name, d.kind ORDER BY d.name`)) as unknown as Array<{ name: string; kind: keyof typeof DESTINATION_KIND_WORDS; n: number }>;
  return rows.map((r) => `${what(r.n)} ${r.name} (${DESTINATION_KIND_WORDS[r.kind] ?? r.kind}): delete ${r.n === 1 ? "it" : "them"} there.`);
}
