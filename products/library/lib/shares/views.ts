/**
 * Every view through a share (design §8.4, §16.7): when, which version, a colleague or a verified address
 * when there is one, and the browser's family. Never an IP address, and never the whole user agent,
 * which says more about a person's machine than "who opened it" needs.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { shareViews } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/** The browser's family from its user agent, and whether it was on a phone: "Safari on a phone", "Chrome". */
export function browserFamily(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  // Order matters: Edge and Opera say Chrome too, and Chrome says Safari.
  const family = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser\//.test(ua)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : "Another browser";
  return /Mobile|Android|iPhone|iPad/.test(ua) ? `${family} on a phone` : family;
}

export async function logView(db: DbOrTx, view: { organisationId: string; shareId: string; version: number | null; viewerId?: string | null; email?: string | null; userAgent: string | null }): Promise<void> {
  await db.insert(shareViews).values({
    id: newId("shv"),
    organisationId: view.organisationId,
    shareId: view.shareId,
    version: view.version,
    viewerId: view.viewerId ?? null,
    email: view.email ?? null,
    browser: browserFamily(view.userAgent),
  });
}

export interface ViewRow {
  shareId: string;
  at: Date;
  version: number | null;
  /** A colleague's name, or a verified address, or null for a link opened without one. */
  who: string | null;
  browser: string;
}

/** The newest views of each of these shares, at most `per` each, with how many there were in all. */
export async function viewsOf(db: DbOrTx, organisationId: string, shareIds: string[], per = 20): Promise<Map<string, { count: number; recent: ViewRow[] }>> {
  const out = new Map<string, { count: number; recent: ViewRow[] }>();
  if (!shareIds.length) return out;
  const rows = (await db.execute(sql`
    SELECT v.share_id, v.viewed_at, v.version, v.browser, coalesce(u.name, v.email) AS who, v.n, v.total
      FROM (SELECT *, row_number() OVER (PARTITION BY share_id ORDER BY viewed_at DESC) AS n, count(*) OVER (PARTITION BY share_id) AS total
              FROM share_views WHERE ${and(eq(shareViews.organisationId, organisationId), inArray(shareViews.shareId, shareIds))}) v
      LEFT JOIN users u ON u.id = v.viewer_id AND u.organisation_id = v.organisation_id
     WHERE v.n <= ${per}
     ORDER BY v.viewed_at DESC`)) as unknown as Array<{ share_id: string; viewed_at: Date | string; version: number | null; browser: string; who: string | null; total: number | string }>;
  for (const r of rows) {
    const entry = out.get(r.share_id) ?? { count: Number(r.total), recent: [] };
    entry.recent.push({ shareId: r.share_id, at: new Date(r.viewed_at), version: r.version, who: r.who, browser: r.browser });
    out.set(r.share_id, entry);
  }
  return out;
}
