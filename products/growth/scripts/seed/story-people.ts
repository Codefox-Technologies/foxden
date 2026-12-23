import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";

/**
 * A contact's id is random on every run, so the seed picks a person by address (`pickKey`), the same
 * everywhere. Anyone a seed part names (an address, or a first and last name written together in any
 * seed file) is never picked for a bounce, a complaint, an unsubscribe or a do-not-mail entry.
 */

let said: { addresses: Set<string>; names: Set<string> } | null = null;

export function storyWords(): { addresses: Set<string>; names: Set<string> } {
  if (said) return said;
  const dir = resolve("scripts/seed");
  const files = [...readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => resolve(dir, f)), resolve("scripts/demo-seed.ts")];
  const text = files.map((f) => readFileSync(f, "utf8")).join("\n");
  const addresses = new Set((text.match(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.example\b/gi) ?? []).map((a) => a.toLowerCase()));
  const names = new Set<string>();
  // "Nina Hale" in words, and ["Nina", "Hale", ...] as the customers' list writes them.
  for (const m of text.matchAll(/\b([A-Z][a-z]+) ([A-Z][a-z']+(?:-[A-Z][a-z']+)?)\b/g)) names.add(`${m[1]} ${m[2]}`.toLowerCase());
  for (const m of text.matchAll(/"([A-Z][a-z]+)",\s*"([A-Z][a-z']+(?:-[A-Z][a-z']+)?)"/g)) names.add(`${m[1]} ${m[2]}`.toLowerCase());
  said = { addresses, names };
  return said;
}

/** In this database now. */
export async function storyContacts(db: Db): Promise<Set<string>> {
  const { addresses, names } = storyWords();
  const rows = (await db.execute(sql`
    SELECT id FROM contacts
    WHERE lower(email) IN ${[...addresses, ""]}
       OR lower(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) IN ${[...names, ""]}`)) as unknown as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

/** The same on every run and database: a digest of their address and what is picked. */
export const pickKey = (email: string, what = ""): string => createHash("sha256").update(`${what}:${email.trim().toLowerCase()}`).digest("hex");

/**
 * The product splits by a digest of each row's contact id, which is random on every run, so the seed
 * keeps the sizes and hands each place to the same address on every database. Run after the fan-out,
 * before anything is handed over.
 */
export async function dealTestByAddress(db: Db, campaignId: string): Promise<void> {
  await db.execute(sql`
    WITH places AS (
      SELECT in_test, variant, row_number() OVER (ORDER BY in_test DESC, variant NULLS LAST) AS n
      FROM campaign_recipients WHERE campaign_id = ${campaignId} AND state = 'queued'),
    people AS (
      SELECT contact_id, row_number() OVER (ORDER BY md5(lower(email)), contact_id) AS n
      FROM campaign_recipients WHERE campaign_id = ${campaignId} AND state = 'queued')
    UPDATE campaign_recipients r SET in_test = places.in_test, variant = places.variant
    FROM places JOIN people ON people.n = places.n
    WHERE r.campaign_id = ${campaignId} AND r.contact_id = people.contact_id`);
}

/** The people the stories need are left out. */
export function stablePick<T extends { email: string; contactId: string }>(rows: readonly T[], story: Set<string>, what = ""): T[] {
  return rows.filter((r) => !story.has(r.contactId)).sort((a, b) => pickKey(a.email, what).localeCompare(pickKey(b.email, what)));
}
