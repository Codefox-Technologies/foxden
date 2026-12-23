import { eq, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { contacts } from "@/lib/db/schema";
import { pageAddress } from "@/lib/pages/pages";
import { fieldsToAsk, filledFrom, firstTimeSet, isProgressive, type KnownFacts } from "./profile";
import type { FormRow } from "./forms";

/** Every answer names fields, never a value. */

type Asking = Pick<FormRow, "id" | "fields" | "newAtOnce">;

/** What Growth knows of one contact, for each of these forms; an archived or missing contact is nobody (an empty map). */
export async function knownFacts(dbx: DbOrTx, contactId: string, formIds: readonly string[]): Promise<Map<string, KnownFacts>> {
  const out = new Map<string, KnownFacts>();
  if (formIds.length === 0) return out;
  const [c] = await dbx
    .select({ firstName: contacts.firstName, lastName: contacts.lastName, company: contacts.company, attributes: contacts.attributes, archivedAt: contacts.archivedAt })
    .from(contacts)
    .where(eq(contacts.id, contactId))
    .limit(1);
  if (!c || c.archivedAt) return out;
  const filled = filledFrom(c);
  // Sign-ups that were not left to expire: each one this person made on the form.
  const counts = (await dbx.execute(sql`
    SELECT form_id, count(*)::int AS n FROM form_signups
    WHERE contact_id = ${contactId} AND form_id IN ${[...formIds]} AND state <> 'expired' GROUP BY form_id`)) as unknown as Array<{ form_id: string; n: number }>;
  for (const id of formIds) out.set(id, { filled, signups: counts.find((r) => r.form_id === id)?.n ?? 0 });
  return out;
}

export async function fieldsFor(dbx: DbOrTx, form: Asking, contactId: string | null): Promise<string[]> {
  if (!contactId || !isProgressive(form)) return firstTimeSet(form);
  const facts = (await knownFacts(dbx, contactId, [form.id])).get(form.id) ?? null;
  return fieldsToAsk(form, facts);
}

/** An address as the email link's handle list holds it: `form:<origin><path>`, no trailing slash, or null. */
export function formAddressKey(address: string): string | null {
  try {
    const u = new URL(address);
    return `form:${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/**
 * A click in Growth's own email to any of these addresses carries a handle (`gk`), so the form knows the person who
 * clicked for a day.
 */
export async function progressiveTargets(dbx: DbOrTx, baseUrl: string = env().BASE_URL): Promise<{ hosts: string[]; addresses: string[] }> {
  const asking = (await dbx.execute(sql`
    SELECT id, public_key FROM forms
    WHERE kind = 'growth' AND archived_at IS NULL AND switched_off_at IS NULL
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(fields) f WHERE coalesce(f->>'ask', 'always') <> 'always')`)) as unknown as Array<{ id: string; public_key: string }>;
  if (asking.length === 0) return { hosts: [], addresses: [] };
  const ids = asking.map((f) => f.id);
  const siteRows = (await dbx.execute(sql`
    SELECT DISTINCT unnest(origins) AS origin FROM sites
    WHERE archived_at IS NULL AND switched_off_at IS NULL AND form_ids && ${`{${ids.join(",")}}`}::text[]`)) as unknown as Array<{ origin: string }>;
  const hosts: string[] = [];
  for (const r of siteRows) {
    try {
      hosts.push(new URL(r.origin).hostname.toLowerCase());
    } catch {
    }
  }
  const pageRows = (await dbx.execute(sql`
    SELECT p.slug, p.is_home, d.host FROM pages p
    JOIN page_versions v ON v.id = p.live_version_id
    LEFT JOIN page_domains d ON d.id = p.domain_id AND d.removed_at IS NULL
    WHERE p.archived_at IS NULL AND v.form_ids && ${`{${ids.join(",")}}`}::text[]`)) as unknown as Array<{ slug: string; is_home: boolean; host: string | null }>;
  const base = baseUrl.replace(/\/+$/, "");
  const addresses = [
    ...asking.map((f) => formAddressKey(`${base}/s/${f.public_key}`)),
    ...pageRows.map((p) => formAddressKey(pageAddress({ slug: p.slug, isHome: p.is_home }, p.host ? { host: p.host } : null, base))),
  ].filter((a): a is string => a !== null);
  return { hosts, addresses };
}
