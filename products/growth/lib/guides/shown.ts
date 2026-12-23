import type { DbOrTx } from "@/lib/db/client";
import { postShownCounts } from "@/lib/blog/showing";
import { siteShownCounts } from "@/lib/sites/sites";
import { shownCounts } from "./guides";

/** The blog's count is its posts and the end of every post. */
export interface GuideShownCount {
  pages: number;
  posts: number;
  sites: number;
  all: number;
}

/** One read per kind of place, for a list of guides. */
export async function shownPlaces(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, GuideShownCount>> {
  const [pages, posts, sites] = await Promise.all([shownCounts(dbx, ids), postShownCounts(dbx, ids), siteShownCounts(dbx, ids)]);
  return new Map(
    ids.map((id) => {
      const c = { pages: pages.get(id) ?? 0, posts: posts.get(id) ?? 0, sites: sites.get(id) ?? 0 };
      return [id, { ...c, all: c.pages + c.posts + c.sites }];
    }),
  );
}
