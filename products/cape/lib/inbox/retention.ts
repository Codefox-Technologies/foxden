import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";

/** The founder's ruling on database review M6: a raw webhook body is kept 30 days. */
export const RAW_BODY_RETENTION_DAYS = 30;

/**
 * The inbox's retention (0073), beside the engine's other retention passes and, like the note sweep, outside any
 * decision: none of this is engine state. Two jobs, each in short batches through its own index, bounded per pass:
 *  - a webhook body older than 30 days loses its bytes and headers (a sha256 of the bytes stays) and gains
 *    `erased_at` — never one whose receipt is still pending, which the engine has yet to read;
 *  - a refused unverified delivery older than 30 days (security review I2: evidence only by then) is deleted, its
 *    inbox row and its payload together.
 * `now()`, not `clock_timestamp()`, in the bounds: a volatile bound is no index condition.
 */
export async function sweepInboxRetention(opts: { batch?: number; limit?: number; stopped?: () => boolean } = {}):
  Promise<{ erased: number; refusedDeleted: number }> {
  const batch = opts.batch ?? 1000, limit = opts.limit ?? 50_000;
  const cutoff = sql`now() - ${RAW_BODY_RETENTION_DAYS} * interval '1 day'`;
  let refusedDeleted = 0, erased = 0;
  for (let done = 0; done < limit && !opts.stopped?.();) {
    const [row] = await db.execute<{ n: number }>(sql`
      WITH c AS (SELECT id, raw_payload_ref FROM observation_inbox WHERE signature_verified = 'no' AND received_at < ${cutoff}
          ORDER BY received_at LIMIT ${batch}),
        i AS (DELETE FROM observation_inbox o USING c WHERE o.id = c.id RETURNING c.raw_payload_ref),
        r AS (DELETE FROM raw_payloads p USING i WHERE p.id = i.raw_payload_ref RETURNING 1)
      SELECT (SELECT count(*) FROM i)::int AS n`);
    refusedDeleted += row.n; done += row.n;
    if (row.n < batch) break;
  }
  // Candidates the pending check keeps are skipped by a cursor, so a long-pending receipt is read once a pass.
  let after: { at: string; id: string } | null = null;
  for (let seen = 0; seen < limit && !opts.stopped?.();) {
    const cursor: SQL = after ? sql`AND (p.created_at, p.id) > (${after.at}::timestamptz, ${after.id})` : sql``;
    const [row]: { seen: number; erased: number; last_at: string | null; last_id: string | null }[] = await db.execute(sql`
      WITH c AS (SELECT p.id, p.created_at FROM raw_payloads p WHERE p.erased_at IS NULL AND p.kind = 'webhook' AND p.created_at < ${cutoff} ${cursor}
          ORDER BY p.created_at, p.id LIMIT ${batch}),
        e AS (UPDATE raw_payloads p SET erased_at = clock_timestamp(), headers = NULL,
            body = CASE WHEN jsonb_typeof(p.body->'bytes') = 'string'
              THEN (p.body - 'bytes') || jsonb_build_object('bytesSha256', encode(sha256(decode(p.body->>'bytes', 'base64')), 'hex'))
              ELSE p.body END
          FROM c WHERE p.id = c.id AND NOT EXISTS (SELECT 1 FROM observation_inbox o WHERE o.raw_payload_ref = p.id AND o.state = 'pending')
          RETURNING 1),
        l AS (SELECT created_at::text AS last_at, id AS last_id FROM c ORDER BY created_at DESC, id DESC LIMIT 1)
      SELECT (SELECT count(*) FROM c)::int AS seen, (SELECT count(*) FROM e)::int AS erased, l.last_at, l.last_id
      FROM (SELECT 1) one LEFT JOIN l ON true`);
    erased += row.erased; seen += row.seen;
    if (row.seen < batch || !row.last_at || !row.last_id) break;
    after = { at: row.last_at, id: row.last_id };
  }
  return { erased, refusedDeleted };
}
