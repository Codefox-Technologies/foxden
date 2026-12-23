/**
 * Re-derive every contact's `normalized_phone` from the raw `phone` under the instance's current
 * `PHONE_REGION`. Run once after changing the region, or after a release that changes how `normalizePhone`
 * reads a number, and only then.
 *
 *   set -a && . ./.env && set +a
 *   npx tsx scripts/renormalize-phones.ts              # dry run, prints a plan
 *   npx tsx scripts/renormalize-phones.ts --apply      # writes
 *
 * Afterwards, run scripts/relink-orphan-calls.ts: calls filed with nobody while the key was wrong stay
 * that way otherwise.
 * BEFORE changing `PHONE_REGION`, save the missed-call blocklist again (Settings, or set_setting
 * missed_call_blocklist): an entry stored as a national number is read under whatever region is current,
 * and afterwards nothing can tell what it meant.
 * Collisions are reported, never resolved: `contacts_normalized_phone_uq` would refuse the second write,
 * and merging people is a person's decision.
 */
import { isNotNull } from "drizzle-orm";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { contacts } from "@/db/schema";
import { normalizePhone } from "@/common/normalize";
import { phoneRegion } from "@/config/env";
import { getSettings } from "@/modules/settings/registry";

async function main() {
  // The dialling region and business clock may be the instance's own rows, remembered by a settings read.
  await getSettings(db);
  const apply = process.argv.includes("--apply");
  const region = phoneRegion();
  console.log(`PHONE_REGION = ${region.code}${region.callingCode ? ` (+${region.callingCode})` : ""}`);
  console.log(apply ? "mode: APPLY\n" : "mode: dry run (pass --apply to write)\n");

  const rows = await db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      phone: contacts.phone,
      stored: contacts.normalizedPhone,
    })
    .from(contacts)
    .where(isNotNull(contacts.phone));

  const changes: { id: string; name: string; from: string | null; to: string | null }[] = [];
  for (const row of rows) {
    const next = normalizePhone(row.phone, region);
    if (next === row.stored) continue;
    const name = `${row.firstName} ${row.lastName}`.trim();
    changes.push({ id: row.id, name, from: row.stored, to: next });
  }

  // Keys another contact already holds: written by this sweep, or in the table and not moving.
  const staying = new Map<string, string>();
  for (const row of rows) {
    if (row.stored && !changes.some((c) => c.id === row.id)) staying.set(row.stored, row.id);
  }
  const claimed = new Map<string, string>();
  const safe: typeof changes = [];
  const collisions: { change: (typeof changes)[number]; heldBy: string }[] = [];
  for (const change of changes) {
    if (!change.to) {
      safe.push(change); // clearing a key never collides
      continue;
    }
    const heldBy = staying.get(change.to) ?? claimed.get(change.to);
    if (heldBy) {
      collisions.push({ change, heldBy });
      continue;
    }
    claimed.set(change.to, change.id);
    safe.push(change);
  }

  for (const c of safe) {
    console.log(`  ${c.id} ${c.name}: ${c.from ?? "(none)"} -> ${c.to ?? "(none)"}`);
  }
  for (const { change, heldBy } of collisions) {
    console.log(
      `  COLLISION ${change.id} ${change.name}: ${change.from ?? "(none)"} -> ${change.to} already held by ${heldBy} — merge these two by hand`,
    );
  }

  if (apply) {
    for (const c of safe) {
      await db.update(contacts).set({ normalizedPhone: c.to }).where(eq(contacts.id, c.id));
    }
  }

  console.log(
    `\n${rows.length} contacts with a phone number scanned; ${safe.length} ${apply ? "updated" : "would change"}, ${collisions.length} collision(s), ${rows.length - changes.length} already correct.`,
  );
  if (apply && safe.length > 0) {
    console.log("Now run: npx tsx scripts/relink-orphan-calls.ts");
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
