import { sql } from "drizzle-orm";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { creditDeal, MODELS, type CreditTouch } from "./credit";
import { getRevenueSettings } from "./rules";

/**
 * A batch is made in one transaction, so nothing reads half of it. 0266's triggers put a deal in `deal_credit_due`
 * when its people gained or lost a touch.
 */

export const CREDIT_EVERY_MS = 60_000;
const BATCH = 200;
const PASSES = 25;

export async function makeCredit(dbx: DbOrTx, ids: string[], lookbackDays?: number): Promise<number> {
  if (!ids.length) return 0;
  // This rewrite does not put these deals back in the queue (0268's trigger reads it); a change by anyone else does.
  await dbx.execute(sql`SELECT set_config('growth.crediting', 'on', true)`);
  const lookback = lookbackDays ?? (await getRevenueSettings(dbx)).lookbackDays;
  const list = JSON.stringify(ids);
  const deals = await dbx.execute<{ id: string; opened_at: string; won_at: string; value_minor: string | null; contact_fennec_ids: string[] }>(sql`
    SELECT id, opened_at::text, won_at::text, value_minor::text, contact_fennec_ids FROM fennec_deals
    WHERE id IN (SELECT value FROM json_array_elements_text(${list}::json))
      AND status = 'won' AND won_at IS NOT NULL AND NOT is_test AND gone_at IS NULL`);
  await dbx.execute(sql`DELETE FROM deal_paths WHERE deal_id IN (SELECT value FROM json_array_elements_text(${list}::json))`);
  const fennecIds = [...new Set(deals.flatMap((d) => d.contact_fennec_ids))];
  const contacts = fennecIds.length
    ? await dbx.execute<{ id: string; fennec_contact_id: string }>(sql`
        SELECT id, fennec_contact_id FROM contacts WHERE fennec_contact_id IN (SELECT value FROM json_array_elements_text(${JSON.stringify(fennecIds)}::json))`)
    : [];
  const contactOf = new Map<string, string[]>();
  for (const c of contacts) contactOf.set(c.fennec_contact_id, [...(contactOf.get(c.fennec_contact_id) ?? []), c.id]);
  const people = [...new Set(contacts.map((c) => c.id))];
  const earliest = deals.reduce((min, d) => Math.min(min, Date.parse(d.opened_at)), Number.POSITIVE_INFINITY) - lookback * 86_400_000;
  const touches = people.length
    ? await dbx.execute<{ id: number; at: string; contact_id: string; day: string; same_day: string }>(sql`
        SELECT id, at::text, contact_id, day::text, same_day FROM touches
        WHERE contact_id IN (SELECT value FROM json_array_elements_text(${JSON.stringify(people)}::json)) AND at >= ${new Date(earliest).toISOString()}::timestamptz`)
    : [];
  const touchesOf = new Map<string, CreditTouch[]>();
  for (const t of touches) {
    const list = touchesOf.get(t.contact_id) ?? [];
    list.push({ id: Number(t.id), at: new Date(t.at), contactId: t.contact_id, day: t.day, sameDay: t.same_day });
    touchesOf.set(t.contact_id, list);
  }
  const paths: Array<{ deal_id: string; touches: number; first_at: string | null; last_at: string | null; kind: string }> = [];
  const lines: Array<{ deal_id: string; model: string; touch_id: number; share: string; value_minor: string | null }> = [];
  for (const d of deals) {
    const theirs = [...new Set(d.contact_fennec_ids.flatMap((f) => contactOf.get(f) ?? []))].flatMap((c) => touchesOf.get(c) ?? []);
    const made = creditDeal({ openedAt: new Date(d.opened_at), wonAt: new Date(d.won_at), valueMinor: d.value_minor === null ? null : Number(d.value_minor) }, theirs, lookback);
    paths.push({ deal_id: d.id, touches: made.touches.length, first_at: made.firstAt?.toISOString() ?? null, last_at: made.lastAt?.toISOString() ?? null, kind: made.kind });
    for (const m of MODELS) for (const l of made.credit[m]) lines.push({ deal_id: d.id, model: m, touch_id: l.touchId, share: l.share, value_minor: l.valueMinor });
  }
  if (paths.length) {
    await dbx.execute(sql`
      INSERT INTO deal_paths (deal_id, touches, first_at, last_at, kind)
      SELECT deal_id, touches, first_at, last_at, kind FROM json_to_recordset(${JSON.stringify(paths)}::json)
        AS x(deal_id text, touches int, first_at timestamptz, last_at timestamptz, kind text)`);
  }
  for (let i = 0; i < lines.length; i += 5000) {
    await dbx.execute(sql`
      INSERT INTO deal_credit (deal_id, model, touch_id, share, value_minor)
      SELECT deal_id, model, touch_id, share::numeric, value_minor::numeric FROM json_to_recordset(${JSON.stringify(lines.slice(i, i + 5000))}::json)
        AS x(deal_id text, model text, touch_id bigint, share text, value_minor text)`);
  }
  await dbx.execute(sql`SELECT set_config('growth.crediting', 'off', true)`);
  return deals.length;
}

export async function runCreditDue(db: Db = getDb()): Promise<{ made: number; left: boolean }> {
  let made = 0;
  for (let pass = 0; pass < PASSES; pass++) {
    const took = await db.transaction(async (tx) => {
      // The batch is taken out of the queue at once, so a deal marked again while it is made goes back in after.
      const due = await tx.execute<{ deal_id: string }>(sql`
        DELETE FROM deal_credit_due WHERE deal_id IN (SELECT deal_id FROM deal_credit_due ORDER BY at, deal_id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
        RETURNING deal_id`);
      if (!due.length) return 0;
      await makeCredit(tx, due.map((d) => d.deal_id), (await getRevenueSettings(tx)).lookbackDays);
      return due.length;
    });
    made += took;
    if (took < BATCH) return { made, left: false };
  }
  return { made, left: true };
}

export async function creditAllDue(dbx: DbOrTx): Promise<void> {
  await dbx.execute(sql`INSERT INTO deal_credit_due (deal_id) SELECT id FROM fennec_deals WHERE status = 'won' UNION SELECT deal_id FROM deal_paths ON CONFLICT DO NOTHING`);
}

export async function runCredit(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  await enqueueNextRun(db, "revenue.credit", jobId, new Date(now.getTime() + CREDIT_EVERY_MS));
  await runCreditDue(db);
}

export async function runCreditAll(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 3, 0));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  await enqueueNextRun(db, "revenue.credit_all", jobId, next);
  await creditAllDue(db);
}

export async function enqueueCreditOnBoot(db: Db = getDb()): Promise<void> {
  const minute = new Date().toISOString().slice(0, 16);
  await enqueueChainOnBoot(db, "revenue.credit", `revenue.credit:boot:${minute}`);
  await enqueueChainOnBoot(db, "revenue.credit_all", `revenue.credit_all:boot:${minute}`);
}
