import { and, asc, eq, gte, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { posts, postTargets, socialAccounts, users } from "@/lib/db/schema";
import type { PostRow } from "@/lib/social/posts";
import { NETWORKS } from "@/lib/social/networks";
import { byHandCopy, POST_STATE_COPY } from "@/lib/social/words";
import { waitingShareLinks } from "@/lib/social/share-links";
import type { CalendarItem, OutwardSource } from "../types";
import { waitingWords } from "../words";

/** A draft with a time moves for anyone who may edit it: the time of a draft is not what is approved. */

export function networksWords(networks: readonly string[]): string {
  const labels = [...new Set(networks)].map((n) => NETWORKS[n as keyof typeof NETWORKS]?.label ?? n);
  if (labels.length <= 1) return labels[0] ?? "No account yet";
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

const toneOf = (tone: string): CalendarItem["tone"] => (tone === "success" || tone === "warning" || tone === "danger" || tone === "info" ? tone : null);

export function postMovable(viewer: User, p: Pick<PostRow, "state" | "ownerId" | "publishAt">, now: Date = new Date()): boolean {
  if (!p.publishAt || p.publishAt.getTime() <= now.getTime()) return false;
  if (p.state === "draft") return true;
  if (p.state === "scheduled") return viewer.kind !== "agent" && (p.ownerId ? p.ownerId === viewer.id : canManage(viewer));
  return false;
}

export function postItem(p: PostRow, networks: string[], viewer: User, wentAt: Date | null, now: Date = new Date(), hand: ReturnType<typeof byHandCopy> = null): CalendarItem {
  const copy = hand ?? POST_STATE_COPY[p.state];
  const decide = viewer.kind !== "agent" && (p.ownerId ? p.ownerId === viewer.id : canManage(viewer));
  const at = p.state === "waiting" ? (p.askedFor ?? p.publishAt ?? p.askedAt!) : wentAt && p.state !== "draft" && p.state !== "scheduled" ? wentAt : (p.publishAt ?? p.finishedAt ?? p.updatedAt);
  return {
    kind: "post",
    id: p.id,
    title: p.name,
    at,
    state: p.state,
    words: !hand && p.state === "waiting" ? waitingWords(decide) : copy.label,
    tone: !hand && p.state === "waiting" ? "warning" : toneOf(copy.tone),
    href: `/posts/${p.id}`,
    networks,
    movable: postMovable(viewer, p, now),
    where: networksWords(networks),
  };
}

export const postSource: OutwardSource = {
  kind: "post",

  async waiting(dbx: DbOrTx, viewer) {
    const rows = await dbx.select({ p: posts, askerName: users.name, askerKind: users.kind }).from(posts).leftJoin(users, eq(users.id, posts.askedBy)).where(eq(posts.state, "waiting")).orderBy(asc(posts.askedAt), asc(posts.id)).limit(100);
    const hand = await dbx.select({ p: posts, network: postTargets.network, accountId: postTargets.accountId, config: socialAccounts.config }).from(postTargets).innerJoin(posts, eq(posts.id, postTargets.postId)).leftJoin(socialAccounts, eq(socialAccounts.id, postTargets.accountId)).where(eq(postTargets.state, "by_hand")).orderBy(asc(posts.publishAt), asc(posts.id)).limit(100);
    const handItems = hand.map(({ p, network, accountId, config }) => ({
      kind: "post" as const,
      id: `${p.id}:${accountId}`,
      byHand: true as const,
      title: p.name,
      detail: p.text.split("\n")[0]!.slice(0, 120) || null,
      href: `/posts/${p.id}#by-hand-${accountId}`,
      asks: "Post it by hand, then mark it posted",
      askedBy: null,
      askedAt: p.publishAt ?? p.releasedAt ?? p.updatedAt,
      askedFor: null,
      note: null,
      // Another network goes by the name its account was given.
      where: network === "other" && typeof (config as { networkName?: unknown } | null)?.networkName === "string" ? String((config as { networkName: string }).networkName) : networksWords([network]),
      decide: viewer.kind !== "agent" && (p.ownerId ? p.ownerId === viewer.id : canManage(viewer)),
    }));
    const links = (await waitingShareLinks(dbx)).map(({ l, postName, ownerId, askerName, askerKind }) => ({
      kind: "post" as const,
      id: `${l.postId}:${l.id}`,
      onPage: true as const,
      title: postName || "Untitled post",
      detail: null,
      href: `/posts/${l.postId}#share`,
      asks: "Show it to someone outside by link",
      askedBy: l.createdBy ? { id: l.createdBy, name: askerName ?? "An assistant", agent: askerKind === "agent" } : null,
      askedAt: l.createdAt,
      askedFor: null,
      note: l.note || null,
      where: `Anyone with the link, for ${l.days === 1 ? "1 day" : `${l.days} days`}`,
      decide: viewer.kind !== "agent" && (!ownerId || ownerId === viewer.id),
    }));
    const offDrawer = [...handItems, ...links];
    if (!rows.length) return offDrawer;
    const ids = [...new Set(rows.flatMap((r) => r.p.accountIds))];
    const nets = new Map(ids.length ? (await dbx.select({ id: socialAccounts.id, network: socialAccounts.network }).from(socialAccounts).where(inArray(socialAccounts.id, ids))).map((a) => [a.id, a.network]) : []);
    // An ask to publish again goes only where it did not go.
    const again = rows.filter((r) => r.p.askedFrom === "partly_published" || r.p.askedFrom === "failed").map((r) => r.p.id);
    const failedNets = new Map<string, string[]>();
    if (again.length) for (const t of await dbx.select({ postId: postTargets.postId, network: postTargets.network }).from(postTargets).where(and(inArray(postTargets.postId, again), eq(postTargets.state, "failed")))) failedNets.set(t.postId, [...(failedNets.get(t.postId) ?? []), t.network]);
    return rows.map(({ p, askerName, askerKind }) => ({
      kind: "post" as const,
      id: p.id,
      title: p.name,
      detail: p.text.split("\n")[0]!.slice(0, 120) || null,
      href: `/posts/${p.id}`,
      asks: p.askedFrom === "partly_published" || p.askedFrom === "failed" ? "Publish it again where it did not go" : p.askedFor ? "Publish it" : "Publish it now",
      askedBy: p.askedBy ? { id: p.askedBy, name: askerName ?? "An assistant", agent: askerKind === "agent" } : null,
      askedAt: p.askedAt ?? p.updatedAt,
      askedFor: p.askedFor,
      note: p.askNote,
      where: networksWords(failedNets.get(p.id) ?? p.accountIds.map((id) => nets.get(id)).filter((n): n is NonNullable<typeof n> => !!n)),
      decide: viewer.kind !== "agent" && (p.ownerId ? p.ownerId === viewer.id : canManage(viewer)),
    })).concat(offDrawer);
  },

  async between(dbx: DbOrTx, from, to, viewer) {
    const went = sql<Date | null>`(SELECT min(t.published_at) FROM post_targets t WHERE t.post_id = ${posts.id} AND t.state = 'published')`;
    const rows = await dbx
      .select({ p: posts, wentAt: went })
      .from(posts)
      .where(
        or(
          and(isNotNull(posts.publishAt), gte(posts.publishAt, from), lt(posts.publishAt, to), inArray(posts.state, ["draft", "scheduled"])),
          and(eq(posts.state, "waiting"), sql`coalesce(${posts.askedFor}, ${posts.publishAt}, ${posts.askedAt}) >= ${from.toISOString()}::timestamptz AND coalesce(${posts.askedFor}, ${posts.publishAt}, ${posts.askedAt}) < ${to.toISOString()}::timestamptz`),
          and(
            inArray(posts.state, ["publishing", "published", "partly_published", "failed"]),
            sql`coalesce((SELECT min(t.published_at) FROM post_targets t WHERE t.post_id = ${posts.id} AND t.state = 'published'), ${posts.finishedAt}, ${posts.publishAt}, ${posts.releasedAt}) >= ${from.toISOString()}::timestamptz`,
            sql`coalesce((SELECT min(t.published_at) FROM post_targets t WHERE t.post_id = ${posts.id} AND t.state = 'published'), ${posts.finishedAt}, ${posts.publishAt}, ${posts.releasedAt}) < ${to.toISOString()}::timestamptz`,
          ),
        ),
      );
    if (!rows.length) return [];
    const ids = [...new Set(rows.flatMap((r) => r.p.accountIds))];
    const targeted = await dbx.select({ postId: postTargets.postId, network: postTargets.network, state: postTargets.state, route: postTargets.route, markedAt: postTargets.markedAt }).from(postTargets).where(inArray(postTargets.postId, rows.map((r) => r.p.id)));
    const nets = new Map(ids.length ? (await dbx.select({ id: socialAccounts.id, network: socialAccounts.network }).from(socialAccounts).where(inArray(socialAccounts.id, ids))).map((a) => [a.id, a.network]) : []);
    const now = new Date();
    return rows.map(({ p, wentAt }) => {
      const fromTargets = targeted.filter((t) => t.postId === p.id).map((t) => t.network);
      const networks = fromTargets.length ? fromTargets : p.accountIds.map((id) => nets.get(id)).filter((n): n is NonNullable<typeof n> => !!n);
      const hand = byHandCopy(p.state, targeted.filter((t) => t.postId === p.id).map((t) => ({ hand: t.route === "manual", state: t.state, marked: !!t.markedAt })));
      return postItem(p, networks, viewer, wentAt ? new Date(wentAt) : p.finishedAt ?? p.releasedAt, now, hand);
    });
  },

  async move(db, by, id, to, via) {
    const { movePost } = await import("@/lib/social/release");
    return movePost(db, by, id, to, via);
  },
};
