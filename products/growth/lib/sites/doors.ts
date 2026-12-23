import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { sites } from "@/lib/db/schema";
import type { SiteRow } from "./sites";

/**
 * The company's own website as a door into the public forms and guides routes: a request whose Origin is one of a
 * live, switched-on site's addresses, for a form or guide that site lists, may post and is answered CORS, and its
 * `via` is honoured. Anything else gets nothing from it. A site whose switch asks for a privacy notice, and has none,
 * opens no door either.
 */

/** The live site whose addresses hold this Origin, or null. */
export async function siteForOrigin(origin: string | null, dbx: DbOrTx = getDb()): Promise<SiteRow | null> {
  if (!origin || origin.length > 300) return null;
  const [row] = await dbx
    .select()
    .from(sites)
    .where(and(isNull(sites.archivedAt), isNull(sites.switchedOffAt), or(ne(sites.privacyUrl, ""), eq(sites.needsPrivacyNotice, false), sql`EXISTS (SELECT 1 FROM revenue_settings r WHERE r.privacy_url <> '')`), sql`${origin} = ANY(${sites.origins})`))
    .limit(1);
  return row ?? null;
}

/**
 * The live site with this key that lists the form, or null: `siteForOrigin`'s live rule, for a request that has no
 * Origin to show. The caller still checks a page origin the browser did say against the site's own.
 */
export async function siteByKeyShowsForm(key: string, formId: string, dbx: DbOrTx = getDb()): Promise<SiteRow | null> {
  if (!/^[a-z0-9]{6,20}$/.test(key)) return null;
  const [row] = await dbx
    .select()
    .from(sites)
    .where(and(isNull(sites.archivedAt), isNull(sites.switchedOffAt), or(ne(sites.privacyUrl, ""), eq(sites.needsPrivacyNotice, false), sql`EXISTS (SELECT 1 FROM revenue_settings r WHERE r.privacy_url <> '')`), eq(sites.publicKey, key)))
    .limit(1);
  return row && row.formIds.includes(formId) ? row : null;
}

/** The live site at this Origin that lists the guide, or null. */
export async function siteShowsGuide(origin: string | null, guideId: string, dbx: DbOrTx = getDb()): Promise<SiteRow | null> {
  const site = await siteForOrigin(origin, dbx);
  return site && site.guideIds.includes(guideId) ? site : null;
}

export function siteVia(raw: unknown): "script" | "popup" | null {
  return raw === "script" || raw === "popup" ? raw : null;
}
