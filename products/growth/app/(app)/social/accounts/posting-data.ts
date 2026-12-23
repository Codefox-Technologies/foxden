import { and, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { posts, postTargets } from "@/lib/db/schema";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import type { PostingTimesInfo } from "@/components/social/PostingTimesDrawer";
import type { AccountView } from "@/lib/social/accounts";
import { bestHourSamples } from "@/lib/social/best-hours.server";
import { earlierPostingTimes, postingTimesOf, postingTimesRefusal } from "@/lib/social/posting-times";
import { takenTimes } from "@/lib/social/queue";
import { QUEUE_LIMITS } from "@/lib/social/words";

const DAY_MS = 86_400_000;

/** The company's and the viewer's own: another person's own account has none to show here. */
export async function postingTimesInfo(dbx: DbOrTx, viewer: User, accounts: readonly AccountView[]): Promise<Record<string, PostingTimesInfo>> {
  const shown = accounts.filter((a) => a.whose !== "someone" && a.state !== "disconnected");
  if (!shown.length) return {};
  const ids = shown.map((a) => a.id);
  const now = new Date();
  const [schedules, taken, samples] = await Promise.all([postingTimesOf(dbx, ids), takenTimes(dbx, ids, now, new Date(now.getTime() + QUEUE_LIMITS.horizonDays * DAY_MS)), bestHourSamples(dbx, ids)]);
  const out: Record<string, PostingTimesInfo> = {};
  for (const a of shown) {
    const s = schedules.get(a.id);
    const mayChange = postingTimesRefusal(viewer, a) === null;
    const earlier = !s?.times.length && mayChange ? await earlierPostingTimes(dbx, a.id) : null;
    out[a.id] = {
      accountId: a.id,
      network: a.network,
      networkLabel: a.networkLabel,
      handle: a.handle,
      displayName: a.displayName,
      whose: a.whose,
      kind: a.kind,
      zone: s?.zone ?? null,
      times: s?.times ?? [],
      taken: (taken[a.id] ?? []).map((t) => t.toISOString()),
      samples: samples[a.id] ?? [],
      mayChange,
      earlier: earlier ? { zone: earlier.zone, times: earlier.times } : null,
      siblings: shown.filter((o) => o.id !== a.id && o.whose === a.whose).map((o) => ({ id: o.id, label: `${o.networkLabel}, ${o.handle}` })),
    };
  }
  return out;
}

/**
 * The company's posts on the company's accounts and the viewer's own on theirs: another person's post stays
 * theirs.
 */
export async function lastPosts(dbx: DbOrTx, viewer: User, accounts: readonly AccountView[]): Promise<Record<string, { id: string; name: string; at: Date }>> {
  const company = accounts.filter((a) => a.whose === "company").map((a) => a.id);
  const mine = accounts.filter((a) => a.whose === "mine").map((a) => a.id);
  if (!company.length && !mine.length) return {};
  const whose = or(
    company.length ? and(inArray(postTargets.accountId, company), isNull(posts.ownerId)) : undefined,
    mine.length ? and(inArray(postTargets.accountId, mine), eq(posts.ownerId, viewer.id)) : undefined,
  );
  const rows = await dbx
    .selectDistinctOn([postTargets.accountId], { accountId: postTargets.accountId, id: posts.id, name: posts.name, at: postTargets.publishedAt })
    .from(postTargets)
    .innerJoin(posts, eq(posts.id, postTargets.postId))
    .where(and(eq(postTargets.state, "published"), isNotNull(postTargets.publishedAt), whose))
    .orderBy(postTargets.accountId, desc(postTargets.publishedAt));
  return Object.fromEntries(rows.flatMap((r) => (r.at ? [[r.accountId, { id: r.id, name: r.name, at: r.at }]] : [])));
}
