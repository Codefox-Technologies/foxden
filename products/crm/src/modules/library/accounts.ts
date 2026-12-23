import { sql } from "drizzle-orm";
import { buildFennecAccountPeople, LIBRARY_ACCOUNT_PEOPLE_MAX, LIBRARY_ACCOUNTS_MAX, libraryAccountEmailSchema } from "@codefox/shared/contracts/library-fennec.ts";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { libraryOrgId } from "./pair";
import { sendAccountPeople } from "./send";

/**
 * Library lets whoever works on an account into the client's space, and stops when they no longer do. The
 * database notes a company in `library_account_changes` whenever its owner or a deal's changes (migration
 * 0240). This says who works on each noted company now: its owner and the owners of its deals that are not
 * lost, active people only. The notes go only once Library has taken it. Sent whether or not the company
 * has a space, so one made later has its people at once.
 */

/**
 * Answers how many companies it said; 0 when there was nothing to say. Throws to be tried again.
 * `nameNobody` takes back what was said before.
 */
export async function flushAccounts(dbx: DbOrTx, send = sendAccountPeople, { nameNobody = false } = {}): Promise<number> {
  const orgId = libraryOrgId();
  if (!orgId) return 0;
  const read = await dbx.transaction(async (tx) => {
    // One reader at a time, and the moment is taken before anything is read: Library keeps the newest it is
    // told, so the worker with the later moment must be the one that read later.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('fennec:library-accounts'))`);
    const [clock] = (await tx.execute(sql`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms`)) as unknown as Array<{ ms: number }>;
    const noted = (await tx.execute(sql`
      SELECT company_id, array_agg(id::text) AS ids FROM library_account_changes GROUP BY company_id ORDER BY min(id) LIMIT ${LIBRARY_ACCOUNTS_MAX}`)) as unknown as Array<{ company_id: string; ids: string[] }>;
    if (!noted.length) return null;
    const rows = (await tx.execute(sql`
      SELECT DISTINCT w.company_id, lower(u.email) AS email
        FROM (SELECT id AS company_id, account_owner_id AS user_id FROM companies
              UNION ALL SELECT company_id, owner_id FROM deals WHERE status <> 'lost') w
        JOIN users u ON u.id = w.user_id AND u.kind = 'person' AND u.disabled_at IS NULL
       WHERE w.company_id = ANY(${sql.param(noted.map((n) => n.company_id))}::text[])
       ORDER BY 1, 2`)) as unknown as Array<{ company_id: string; email: string }>;
    return { at: new Date(Number(clock!.ms)), noted, rows };
  });
  if (!read) return 0;
  const people = new Map<string, string[]>(read.noted.map((n) => [n.company_id, []]));
  // An address the contract does not take must not hold everyone else's back.
  for (const r of read.rows) if (!nameNobody && libraryAccountEmailSchema.safeParse(r.email).success) people.get(r.company_id)!.push(r.email);
  await send(
    buildFennecAccountPeople({
      orgId,
      id: newId("lev"),
      emittedAt: read.at,
      accounts: [...people].map(([companyId, who]) => ({ companyId, people: who.slice(0, LIBRARY_ACCOUNT_PEOPLE_MAX) })),
    }),
  );
  // Only the notes read above: one written since is said next time.
  await dbx.execute(sql`DELETE FROM library_account_changes WHERE id = ANY(${sql.param(read.noted.flatMap((n) => n.ids))}::bigint[])`);
  return read.noted.length;
}

/**
 * Library may have gone back to an earlier copy of itself, and would otherwise keep a former owner's right
 * for ever.
 */
export async function noteEveryAccount(dbx: DbOrTx): Promise<void> {
  await dbx.execute(sql`INSERT INTO library_account_changes (company_id) SELECT id FROM companies c WHERE NOT EXISTS (SELECT 1 FROM library_account_changes n WHERE n.company_id = c.id)`);
}

/** While no Library takes them, one note per company is enough. */
export async function pruneAccountChanges(dbx: DbOrTx): Promise<void> {
  await dbx.execute(sql`DELETE FROM library_account_changes a USING library_account_changes b WHERE a.company_id = b.company_id AND a.id < b.id`);
}
