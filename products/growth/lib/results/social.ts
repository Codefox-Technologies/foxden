import { and, desc, eq, gte, isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { posts, postTargets } from "@/lib/db/schema";
import { postPictures } from "@/lib/home/brief";
import { NETWORKS } from "@/lib/social/networks";
import type { NetworkId } from "@/lib/social/networks/types";

/**
 * Each post published since a moment, newest first, with each network's own leading figure. Never a total across
 * networks: they count different things.
 */
export interface PostFigureRow {
  id: string;
  name: string;
  publishedAt: Date;
  picture: string | null;
  lines: Array<{ network: NetworkId; label: string; value: number }>;
}

export async function postFiguresSince(dbx: DbOrTx, since: Date, limit = 8): Promise<PostFigureRow[]> {
  const rows = await dbx
    .select({ postId: postTargets.postId, network: postTargets.network, figures: postTargets.figures, publishedAt: postTargets.publishedAt, name: posts.name })
    .from(postTargets)
    .innerJoin(posts, eq(posts.id, postTargets.postId))
    .where(and(eq(postTargets.state, "published"), isNotNull(postTargets.figures), gte(postTargets.publishedAt, since)))
    .orderBy(desc(postTargets.publishedAt));
  const byPost = new Map<string, PostFigureRow>();
  for (const r of rows) {
    const network = NETWORKS[r.network];
    const lead = network?.limits.figures.find((f) => r.figures?.[f] !== undefined);
    if (!network || !lead) continue;
    const row = byPost.get(r.postId) ?? { id: r.postId, name: r.name, publishedAt: r.publishedAt!, picture: null, lines: [] };
    if (r.publishedAt && r.publishedAt < row.publishedAt) row.publishedAt = r.publishedAt;
    if (!row.lines.some((l) => l.network === r.network)) row.lines.push({ network: r.network, label: (network.figureWords[lead]?.label ?? lead).toLowerCase(), value: r.figures![lead]! });
    byPost.set(r.postId, row);
  }
  const list = [...byPost.values()].sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime()).slice(0, limit);
  const pics = await postPictures(dbx, list.map((p) => p.id));
  return list.map((p) => ({ ...p, picture: pics.get(p.id) ?? null }));
}

