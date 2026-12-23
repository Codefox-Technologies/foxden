import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { siteVisitors } from "@/lib/db/schema";
import type { TrackedSiteRow } from "@/lib/revenue/sites";
import { rememberingSiteOn } from "@/lib/revenue/module";

/**
 * The remembered visitor, read the way revenue remembers them and never otherwise: only on a host a live site that
 * remembers holds, only from the `_gv` cookie revenue's own script set there, and only when that id is a visitor row.
 * Pages writes nothing. `./personalise.ts` holds the gates.
 */

export type KnownVisitor = { site: TrackedSiteRow; visitor: typeof siteVisitors.$inferSelect; objected: boolean };

export function visitorCookie(req: { headers: { get(name: string): string | null } }): string | null {
  return /(?:^|;\s*)_gv=([A-Za-z0-9]{22})(?:;|$)/.exec(req.headers.get("cookie") ?? "")?.[1] ?? null;
}

/** The site that remembers on `host` and the visitor id the request carries there, or null (nothing to read). */
export async function rememberedId(dbx: DbOrTx, req: { headers: { get(name: string): string | null } }, host: string): Promise<{ site: TrackedSiteRow; id: string } | null> {
  const id = visitorCookie(req);
  if (!id) return null;
  const site = await rememberingSiteOn(host, dbx);
  return site ? { site, id } : null;
}

/** What a query joined to `site_visitors` on the visitor's id adds: the row (null when there is none) and any objection. */
export const knownColumns = {
  visitor: siteVisitors,
  objected: sql<boolean>`EXISTS (SELECT 1 FROM visit_objections o WHERE o.contact_id = ${siteVisitors.contactId})`,
};
