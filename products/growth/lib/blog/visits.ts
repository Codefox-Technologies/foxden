import { sql } from "drizzle-orm";
import { analyticsSettingsNow } from "@/lib/analytics/settings";
import { placeOf } from "@/lib/analytics/geo";
import { countSurfacePlace, countSurfaceVisit } from "@/lib/analytics/surface-visits";
import type { Db } from "@/lib/db/client";
import { boundedSource, countable, hostOf, sourceOf, utcDay, visitorMayCount } from "@/lib/pages/visits";

/**
 * By the pages area's rules exactly (`lib/pages/visits.ts`): a count, and nothing about who opened it: no cookie,
 * nothing stored on the visitor's device, no identifier.
 */

export type BlogTarget = string;

export async function countBlogView(db: Db, input: { target: BlogTarget; req: Request; ip: string | null; signedInHere: boolean; ownHosts: readonly string[]; now?: Date }): Promise<boolean> {
  if (!countable(input.req, { signedInHere: input.signedInHere })) return false;
  if (!visitorMayCount("growth-blog-view", input.ip)) return false;
  const now = input.now ?? new Date();
  const day = utcDay(now);
  const source = boundedSource(`blog:${input.target}`, day, sourceOf(new URL(input.req.url), input.req.headers.get("referer"), input.ownHosts));
  await db.execute(sql`
    INSERT INTO blog_visits (target, day, source, views) VALUES (${input.target}, ${day}, ${source}, 1)
    ON CONFLICT (target, day, source) DO UPDATE SET views = blog_visits.views + 1`);
  const counting = await analyticsSettingsNow(db);
  const place = counting.blogNoCountries ? null : await placeOf(input.ip, { regions: false });
  if (!counting.blogViewsOnly) {
    await countSurfaceVisit(db, { kind: "blog", host: hostOf(input.req), item: input.target, ip: input.ip, browser: input.req.headers.get("user-agent") ?? "", now, place });
  } else if (place) await countSurfacePlace(db, { kind: "blog", item: input.target, now, place });
  return true;
}
