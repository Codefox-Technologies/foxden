import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { adSettings, users } from "@/lib/db/schema";
import { recordAdsPermission } from "./permission";
import type { AdsNamed } from "@/lib/db/schema";

export const ALL: AdsNamed[] = ["google_ads", "linkedin_ads", "meta_ads", "microsoft_ads"];

export async function seedPeople() {
  const [manager, member, agent] = await getDb()
    .insert(users)
    .values([
      { id: "usr_manager", email: "tamsin@growth.test", name: "Tamsin Reed", role: "admin" },
      { id: "usr_member", email: "mia@growth.test", name: "Mia", role: "member" },
      { id: "usr_agent", email: "fox@agents.growth.test", name: "Fox", role: "member", kind: "agent" },
    ])
    .returning();
  return { manager: manager!, member: member!, agent: agent! };
}

export const cid = (n: number): string => `con_${String(n).padStart(12, "0")}`;
export const mail = (n: number): string => `p${n}@example.test`;

export async function seedContacts(from: number, to: number, extra: { company?: (n: number) => string | null; email?: (n: number) => string } = {}): Promise<string[]> {
  const ids: string[] = [];
  for (let n = from; n <= to; n++) {
    const email = extra.email?.(n) ?? mail(n);
    await getDb().execute(sql`
      INSERT INTO contacts (id, email, normalized_email, first_name, last_name, company, source)
      VALUES (${cid(n)}, ${email}, ${email.toLowerCase()}, 'Person', ${`Number ${n}`}, ${extra.company?.(n) ?? null}, 'added')`);
    ids.push(cid(n));
  }
  return ids;
}

export async function sayYes(ids: readonly string[], named: AdsNamed[] = ALL): Promise<void> {
  await getDb().transaction((tx) => recordAdsPermission(tx, ids.map((contactId) => ({ contactId, answer: "yes" as const, source: "form" as const, named, evidence: { words: "Larkmoor may use my email address for ads on Google, Facebook, LinkedIn and Bing.", words_version: 1 } }))));
}

export async function sayNo(ids: readonly string[]): Promise<void> {
  await getDb().transaction((tx) => recordAdsPermission(tx, ids.map((contactId) => ({ contactId, answer: "no" as const, source: "preferences" as const }))));
}

export async function setAds(patch: Partial<typeof adSettings.$inferInsert>): Promise<void> {
  await getDb().insert(adSettings).values({ id: "default", ...patch }).onConflictDoUpdate({ target: adSettings.id, set: patch });
}
