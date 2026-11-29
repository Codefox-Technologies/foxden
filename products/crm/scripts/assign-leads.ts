/**
 * Bulk-assign every currently UNASSIGNED lead to one owner (by email), through the
 * app's `assignLead` service — so each assignment is audited and logged on the
 * timeline exactly like the UI's single-assign. Already-owned leads are left
 * untouched (this never reassigns another rep's lead).
 *
 * Usage (inside the worker container, which has tsx + DATABASE_URL):
 *   docker compose exec worker npx tsx scripts/assign-leads.ts owner@codefox.ai
 */
import { isNull, sql as dsql } from "drizzle-orm";
import { db, sql } from "../src/db/client";
import { leads, users } from "../src/db/schema";
import { assignLead } from "../src/modules/leads/service";

async function main(): Promise<void> {
  const email = (process.argv[2] ?? "").trim().toLowerCase();
  if (!email) {
    console.error("Usage: npx tsx scripts/assign-leads.ts <owner-email>");
    await sql.end();
    process.exit(1);
  }
  const [owner] = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(dsql`lower(${users.email}) = ${email}`)
    .limit(1);
  if (!owner) {
    console.error(`No user with email ${email}`);
    await sql.end();
    process.exit(1);
  }

  const unassigned = await db.select({ id: leads.id }).from(leads).where(isNull(leads.ownerId));
  console.log(`Assigning ${unassigned.length} unassigned lead(s) to ${owner.name} <${email}>…`);

  let done = 0;
  let failed = 0;
  for (const l of unassigned) {
    try {
      await db.transaction((tx) =>
        assignLead(tx, { leadId: l.id, ownerId: owner.id, actorUserId: owner.id }),
      );
      done++;
    } catch (err) {
      failed++;
      console.error(`  ${l.id}: ${err instanceof Error ? err.message : err}`);
    }
  }
  console.log(`Done. ${done} assigned, ${failed} failed.`);
  await sql.end();
}

main().catch(async (err) => {
  console.error(err);
  await sql.end();
  process.exit(1);
});
