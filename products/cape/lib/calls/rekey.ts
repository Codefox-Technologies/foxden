import type postgres from "postgres";
import { numberKey } from "./number-key";

/**
 * Fills the keyed lookup column, which needs `APP_SECRET` and so cannot be a migration: at boot for missing keys only, and over every
 * row by the script after a rotation. Idempotent.
 */
export async function rekeyCallerNumbers(sql: postgres.Sql, secret: string, opts: { all: boolean }): Promise<{ keyed: number }> {
  let keyed = 0;
  const missingOnly = opts.all ? sql`` : sql`AND number_key IS NULL`;
  for (let after = ""; ;) {
    const rows = await sql<{ interaction_id: string; tenant_id: string; e164: string }[]>`SELECT interaction_id, tenant_id, e164 FROM caller_numbers
      WHERE number_class = 'presented' ${missingOnly} AND interaction_id > ${after} ORDER BY interaction_id LIMIT 500`;
    if (!rows.length) return { keyed };
    // One statement per batch: a row at a time took minutes on a large table.
    await sql`UPDATE caller_numbers c SET number_key = decode(v.k, 'hex')
      FROM unnest(${rows.map(r => r.interaction_id)}::text[], ${rows.map(r => numberKey(secret, r.tenant_id, r.e164).toString("hex"))}::text[]) AS v(id, k)
      WHERE c.interaction_id = v.id`;
    keyed += rows.length;
    after = rows.at(-1)!.interaction_id;
  }
}

export async function callerNumberKeysMatch(sql: postgres.Sql, secret: string): Promise<boolean | null> {
  const [row] = await sql<{ tenant_id: string; e164: string; number_key: Buffer }[]>`SELECT tenant_id, e164, number_key FROM caller_numbers
    WHERE number_key IS NOT NULL ORDER BY started_at DESC LIMIT 1`;
  if (!row) return null;
  return Buffer.from(row.number_key).equals(numberKey(secret, row.tenant_id, row.e164));
}
