import { sql } from "drizzle-orm";
import { rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { DAY_MS, defineRecurring } from "@/lib/jobs/recurring";

/**
 * security_event keeps 400 days, and its IP addresses and user agents 90. The table's trigger refuses
 * every update and delete unless this transaction sets `sechura.security_event_purge`.
 */
export const SECURITY_EVENT_RETENTION_DAYS = 400;
export const SECURITY_EVENT_ADDRESS_DAYS = 90;
const BATCH = 5_000;

async function inBatches(step: (tx: Tx) => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await withCommandTx(async (tx) => {
      await tx.execute(sql`SET LOCAL sechura.security_event_purge = 'on'`);
      return step(tx);
    });
    total += n;
    if (n < BATCH) return total;
  }
}

export function blankSecurityEventAddresses(): Promise<number> {
  return inBatches(async (tx) => (await rows(tx, sql`
    UPDATE security_event SET ip = NULL, user_agent = NULL WHERE id IN (
      SELECT id FROM security_event
      WHERE at < now() - make_interval(days => ${SECURITY_EVENT_ADDRESS_DAYS}::int) AND (ip IS NOT NULL OR user_agent IS NOT NULL)
      LIMIT ${BATCH})
    RETURNING id`)).length);
}

export function purgeSecurityEvents(): Promise<number> {
  return inBatches(async (tx) => (await rows(tx, sql`
    DELETE FROM security_event WHERE id IN (
      SELECT id FROM security_event WHERE at < now() - make_interval(days => ${SECURITY_EVENT_RETENTION_DAYS}::int) LIMIT ${BATCH})
    RETURNING id`)).length);
}

defineRecurring({
  kind: "security.purge", everyMs: DAY_MS,
  run: async () => { await blankSecurityEventAddresses(); await purgeSecurityEvents(); },
});
