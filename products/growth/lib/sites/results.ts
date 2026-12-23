import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { formSignups, guideRequests, siteCounts } from "@/lib/db/schema";
import { piecesByKey } from "./counts";
import type { SiteRow } from "./sites";
import { wallsOf } from "./walls";

/** Days are UTC days. The script sends nothing about who a visitor is. */

export const SITE_RESULT_DAYS = [7, 30, 90] as const;

export interface SitePieceResult {
  kind: "form" | "guide";
  key: string;
  id: string;
  name: string;
  drawn: number;
  came: number;
}

export interface SiteResults {
  days: number;
  drawn: number;
  signups: number;
  requests: number;
  /** The pop-up's: times it opened, was closed, and what came through it (sign-ups and guide requests). */
  shown: number;
  closed: number;
  popupSignups: number;
  popupRequests: number;
  pieces: SitePieceResult[];
}

const hostOf = (origin: string): string => new URL(origin).hostname.toLowerCase();

export async function siteResults(dbx: DbOrTx, site: Pick<SiteRow, "id" | "origins" | "formIds" | "guideIds" | "walls">, days: number, now: Date = new Date()): Promise<SiteResults> {
  const from = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const since = new Date(`${from}T00:00:00.000Z`);
  const [counts, keys] = await Promise.all([
    dbx
      .select({ event: siteCounts.event, piece: siteCounts.piece, n: sql<number>`sum(${siteCounts.count})::int` })
      .from(siteCounts)
      .where(and(eq(siteCounts.siteId, site.id), gte(siteCounts.day, from)))
      .groupBy(siteCounts.event, siteCounts.piece),
    piecesByKey(dbx, site),
  ]);
  const hosts = [...new Set(site.origins.map(hostOf))];
  const hostList = sql`ARRAY[${sql.join(hosts.map((h) => sql`${h}`), sql`, `)}]::text[]`;
  const [[popSignups], [popRequests]] = await Promise.all([
    dbx
      .select({ n: sql<number>`count(*)::int` })
      .from(formSignups)
      .where(and(gte(formSignups.createdAt, since), sql`${formSignups.evidence} ->> 'page' = 'popup'`, sql`${formSignups.evidence} ->> 'host' = ANY(${hostList})`)),
    dbx
      .select({ n: sql<number>`count(*)::int` })
      .from(guideRequests)
      .where(and(gte(guideRequests.createdAt, since), sql`${guideRequests.via} ->> 'kind' = 'popup'`, sql`${guideRequests.via} ->> 'host' = ANY(${hostList})`)),
  ]);
  const asked = site.guideIds.length
    ? await dbx
        .select({ guideId: guideRequests.guideId, n: sql<number>`count(*)::int` })
        .from(guideRequests)
        .where(and(inArray(guideRequests.guideId, site.guideIds), gte(guideRequests.createdAt, since), sql`${guideRequests.via} ->> 'kind' IN ('script', 'popup')`, sql`${guideRequests.via} ->> 'host' = ANY(ARRAY[${sql.join(hosts.map((h) => sql`${h}`), sql`, `)}]::text[])`))
        .groupBy(guideRequests.guideId)
    : [];
  const sum = (event: string, piece?: string) => counts.filter((c) => c.event === event && (piece === undefined || c.piece === piece)).reduce((a, c) => a + c.n, 0);
  const pieces: SitePieceResult[] = [...keys.entries()].map(([key, p]) => ({
    kind: p.kind,
    key,
    id: p.id,
    name: p.name,
    drawn: sum("inline", key),
    came: p.kind === "form" ? sum("signup", key) : (asked.find((a) => a.guideId === p.id)?.n ?? 0),
  }));
  const order = [...site.formIds, ...site.guideIds];
  pieces.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  // Drawn counts forms and guides, not walls.
  const walls = new Set(wallsOf(site.walls).map((w) => w.key));
  return {
    days,
    drawn: counts.filter((c) => c.event === "inline" && !walls.has(c.piece)).reduce((a, c) => a + c.n, 0),
    signups: sum("signup"),
    requests: asked.reduce((a, r) => a + r.n, 0),
    shown: sum("shown"),
    closed: sum("closed"),
    popupSignups: popSignups?.n ?? 0,
    popupRequests: popRequests?.n ?? 0,
    pieces,
  };
}
