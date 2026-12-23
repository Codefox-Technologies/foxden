import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pageDomains } from "@/lib/db/schema";
import { livePostAddress } from "@/lib/blog/showing";
import { pageAddress } from "@/lib/pages/pages";
import { emitGrowthEvent } from "./emit";

/** Each names the company's own thing and its public address; never its words. */

export async function postPublished(dbx: DbOrTx, postId: string, networks: ReadonlyArray<{ network: string; name: string; url: string | null }>, now: Date): Promise<void> {
  if (networks.length === 0) return;
  await emitGrowthEvent(dbx, "growth.post.published", {
    ref: `pst:${postId}`,
    subject: { post_id: postId },
    data: { networks: networks.map((n) => ({ network: n.network, name: n.name.slice(0, 200), url: n.url && /^https?:\/\//i.test(n.url) ? n.url.slice(0, 2000) : null })) },
    now,
  });
}

export async function pagePublished(
  dbx: DbOrTx,
  page: { id: string; name: string; slug: string; isHome: boolean; domainId: string | null },
  version: { id: string; number: number },
  /** Null when a test's clear leader was made the page by itself. */
  by: string | null,
  now: Date,
): Promise<void> {
  const [domain] = page.domainId ? await dbx.select({ host: pageDomains.host }).from(pageDomains).where(eq(pageDomains.id, page.domainId)).limit(1) : [];
  await emitGrowthEvent(dbx, "growth.page.published", {
    ref: `pgv:${version.id}`,
    subject: { page_id: page.id, version_id: version.id },
    data: { page_name: page.name, version: version.number, url: pageAddress(page, domain ?? null) },
    by,
    now,
  });
}

export async function blogPostPublished(dbx: DbOrTx, post: { id: string; title: string }, version: number, opts: { scheduled: boolean; by: string | null; now: Date }): Promise<void> {
  const url = await livePostAddress(dbx, post.id);
  await emitGrowthEvent(dbx, "growth.blog_post.published", {
    ref: `bpo:${post.id}:${version}`,
    subject: { blog_post_id: post.id, version },
    data: { title: post.title.slice(0, 200), url: url && /^https?:\/\//i.test(url) ? url.slice(0, 2000) : null, scheduled: opts.scheduled },
    by: opts.by,
    now: opts.now,
  });
}
