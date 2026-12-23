import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { ACTIVITY_KINDS, UNAVAILABLE_WORDS, type ActivityKindDef } from "./kinds";

/** Page views need a site that remembers visitors. A kind that cannot work here is still offered, with why. */
export async function remembersVisitors(dbx: DbOrTx): Promise<boolean> {
  const [row] = await dbx.execute<{ one: number }>(sql`SELECT 1 AS one FROM tracked_sites WHERE archived_at IS NULL AND mode = 'remember' LIMIT 1`);
  return !!row;
}

export interface KindHere extends ActivityKindDef {
  available: boolean;
  why: string | null;
}

export async function kindsHere(dbx: DbOrTx): Promise<KindHere[]> {
  const remembers = await remembersVisitors(dbx);
  return ACTIVITY_KINDS.map((k) => {
    const why = k.needs === "remembering_site" && !remembers ? UNAVAILABLE_WORDS.remembering_site : k.needs === "site_events" ? UNAVAILABLE_WORDS.site_events : null;
    return { ...k, available: why === null, why };
  });
}
