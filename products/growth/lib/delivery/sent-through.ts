import { inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { mailServices } from "@/lib/db/schema";
import { serviceOf } from "./identity";

/** A removed service is still named. Rows that never went are not counted. */
export interface SentThrough {
  serviceId: string | null;
  name: string;
  count: number;
}

export async function sentThrough(dbx: DbOrTx, campaignId: string): Promise<SentThrough[]> {
  const rows = (await dbx.execute(sql`
    SELECT first_provider, count(*)::int AS n FROM campaign_recipients
    WHERE campaign_id = ${campaignId} AND first_provider IS NOT NULL AND state IN ('sent', 'delivered', 'bounced', 'complained')
    GROUP BY first_provider`)) as unknown as Array<{ first_provider: string; n: number }>;
  const byService = new Map<string | null, number>();
  for (const r of rows) {
    const id = serviceOf(r.first_provider);
    byService.set(id, (byService.get(id) ?? 0) + r.n);
  }
  const ids = [...byService.keys()].filter((id): id is string => id !== null);
  const names = new Map(ids.length ? (await dbx.select({ id: mailServices.id, name: mailServices.name }).from(mailServices).where(inArray(mailServices.id, ids))).map((s) => [s.id, s.name]) : []);
  return [...byService.entries()]
    .map(([serviceId, count]) => ({ serviceId, name: serviceId ? (names.get(serviceId) ?? "A mail service") : "A mail service", count }))
    .sort((a, b) => b.count - a.count);
}

export interface Failover {
  at: Date;
  rested: string;
  fallback: string;
  carried: number;
  /** Null while it still rests. */
  until: Date | null;
}

const CAUSE_WORDS: Readonly<Record<string, string>> = {
  outage: "could not be reached",
  key: "refused its key",
  capacity: "had used up its quota",
  setup: "was not set up for this mail",
};

export async function failovers(dbx: DbOrTx, campaignId: string): Promise<Failover[]> {
  const rests = (await dbx.execute(sql`
    SELECT a.target_id AS service_id, a.at, a.meta->>'cause' AS cause, a.meta->>'fallback_id' AS fallback_id,
      (SELECT min(b.at) FROM audit_events b WHERE b.action = 'mail.service_back' AND b.target_id = a.target_id AND b.at > a.at) AS until
    FROM audit_events a
    WHERE a.action = 'mail.service_resting' AND a.meta->>'campaign_id' = ${campaignId} AND a.meta->>'fallback_id' IS NOT NULL
    ORDER BY a.at`)) as unknown as Array<{ service_id: string; at: string; cause: string | null; fallback_id: string; until: string | null }>;
  if (rests.length === 0) return [];
  const through = await sentThrough(dbx, campaignId);
  const ids = [...new Set(rests.flatMap((r) => [r.service_id, r.fallback_id]))];
  const names = new Map((await dbx.select({ id: mailServices.id, name: mailServices.name }).from(mailServices).where(inArray(mailServices.id, ids))).map((s) => [s.id, s.name]));
  return rests.map((r) => ({
    at: new Date(r.at),
    rested: `${names.get(r.service_id) ?? "A mail service"} ${CAUSE_WORDS[r.cause ?? ""] ?? "could not take mail"}`,
    fallback: names.get(r.fallback_id) ?? "the fallback",
    carried: through.find((t) => t.serviceId === r.fallback_id)?.count ?? 0,
    until: r.until ? new Date(r.until) : null,
  }));
}
