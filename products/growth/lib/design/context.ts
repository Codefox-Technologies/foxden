import { sql } from "drizzle-orm";
import { companyAddress } from "@/lib/company/address";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { bookingPeople, type BookingPerson } from "@/lib/booking/people";
import { liveAsks } from "@/lib/feedback/asks";
import { companyBrand } from "@/lib/settings/workspace";
import { webCopyStandIn, type MergeValues, type RenderContext } from "./render";

export type DesignContext = Omit<RenderContext, "values" | "subject" | "link"> & { attributeKeys: string[]; bookingPeople: BookingPerson[] };

/**
 * No reader is behind them. Always https: the renderer refuses anything else, so a development server on plain http
 * still renders.
 */
export function previewUnsubscribeUrl(baseUrl = env().BASE_URL): string {
  return `${baseUrl.replace(/^http:\/\//i, "https://").replace(/\/+$/, "")}/u/preview`;
}

export function previewWebCopyUrl(baseUrl = env().BASE_URL): string {
  return webCopyStandIn(baseUrl);
}

export async function attributeKeys(db: DbOrTx): Promise<string[]> {
  const rows = (await db.execute(sql`SELECT k FROM contacts c, jsonb_object_keys(c.attributes) k WHERE c.archived_at IS NULL GROUP BY k ORDER BY count(*) DESC, k LIMIT 200`)) as unknown as Array<{ k: string }>;
  return rows.map((r) => r.k);
}

export async function designContext(db: DbOrTx): Promise<DesignContext> {
  const [brand, name, address, keys, asks, people] = await Promise.all([companyBrand(), companyName(db), companyAddress(db), attributeKeys(db), liveAsks(db), bookingPeople(db)]);
  return {
    companyAccent: brand?.accent ?? null,
    company: { name, address, logoUrl: brand?.logoUrl ?? null },
    baseUrl: env().BASE_URL,
    unsubscribeUrl: previewUnsubscribeUrl(),
    attributeKeys: keys,
    // Empty while Arctic is not linked, so the editor does not offer one.
    bookingPeople: people,
    asks,
  };
}

/** Split at the first space. */
export function personValues(person: { name: string | null; email: string }, company: string): MergeValues {
  const [first, ...rest] = (person.name ?? "").trim().split(/\s+/);
  return { first_name: first || null, last_name: rest.join(" ") || null, email: person.email, company, attributes: {} };
}
