import type postgres from "postgres";
import { numberKey } from "./number-key";

/**
 * The keyed lookup column of `caller_numbers` (PD-4) needs `APP_SECRET`, which
 * no SQL migration can read: 0023 leaves it NULL on the rows it found, and
 * this fills it. The worker runs it beside the engine at boot (missing keys only), and
 * `scripts/caller-number-keys.ts --rekey` runs it over every row after
 * `APP_SECRET` is rotated. Idempotent; a row is keyed from its own stored
 * E.164 under its own tenant's key.
 */
export async function rekeyCallerNumbers(sql: postgres.Sql, secret: string, opts: { all: boolean }): Promise<{ keyed: number }> {
  let keyed = 0;
  const missingOnly = opts.all ? sql`` : sql`AND number_key IS NULL`;
  for (let after = ""; ;) {
    const rows = await sql<{ interaction_id: string; tenant_id: string; e164: string }[]>`SELECT interaction_id, tenant_id, e164 FROM caller_numbers
      WHERE number_class = 'presented' ${missingOnly} AND interaction_id > ${after} ORDER BY interaction_id LIMIT 500`;
    if (!rows.length) return { keyed };
    // One statement per batch (review 2a M1: a row at a time was 1.5 ms each — minutes on a large table).
    await sql`UPDATE caller_numbers c SET number_key = decode(v.k, 'hex')
      FROM unnest(${rows.map(r => r.interaction_id)}::text[], ${rows.map(r => numberKey(secret, r.tenant_id, r.e164).toString("hex"))}::text[]) AS v(id, k)
      WHERE c.interaction_id = v.id`;
    keyed += rows.length;
    after = rows.at(-1)!.interaction_id;
  }
}

/** Whether a stored key was made under this secret: a sample, for the worker's boot line after a rotation nobody re-keyed. */
export async function callerNumberKeysMatch(sql: postgres.Sql, secret: string): Promise<boolean | null> {
  const [row] = await sql<{ tenant_id: string; e164: string; number_key: Buffer }[]>`SELECT tenant_id, e164, number_key FROM caller_numbers
    WHERE number_key IS NOT NULL ORDER BY started_at DESC LIMIT 1`;
  if (!row) return null;
  return Buffer.from(row.number_key).equals(numberKey(secret, row.tenant_id, row.e164));
}
