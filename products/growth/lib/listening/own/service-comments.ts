import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { postTargets } from "@/lib/db/schema";
import type { AccountRow } from "@/lib/social/accounts";
import type { ServiceId } from "@/lib/social/services";
import { postsByRemote } from "./reading";
import { segment, type Pages } from "./service-pages";
import type { Heard } from "./types";

interface Author { id?: string; platformUserId?: string; name?: string; username?: string; profileUrl?: string; isOwner?: boolean }
export interface PublicComment {
  id: string; accountId?: string; platformCommentId?: string; postId?: string; platformPostId?: string;
  message?: string | { text?: string }; text?: string; content?: string;
  createdTime?: string; createdAt?: string; created_at?: string; timestamp?: string; created_time?: string; created?: { time?: number };
  url?: string; permalink?: string; permalink_url?: string;
  parentId?: string; parent_id?: string; comment_id?: string; comment_urn?: string;
  author?: Author | string; from?: Author; user?: Author; username?: string;
  likeCount?: number; like_count?: number; replies?: PublicComment[]; replyCount?: number; repliesHasMore?: boolean; comment_count?: number;
  is_owner?: boolean; hidden?: boolean; is_hidden?: boolean;
  authorName?: string; authorUsername?: string; authorUrn?: string; publishedAt?: string;
}
interface Post { id: string; accountId: string; permalink?: string; isAd?: boolean; platform?: string }

export function publicItem(account: AccountRow, c: PublicComment, kind: "addressed" | "comment", fallback: string): Heard | null {
  const author = c.from ?? c.user ?? (typeof c.author === "string" ? { name: c.author, id: c.author } : c.author);
  const id = author?.platformUserId ?? author?.id ?? c.authorUrn;
  const handle = author?.username ?? c.username ?? c.authorUsername;
  const self = account.handle.replace(/^@/, "").toLowerCase();
  const ownUsername = typeof account.config.platformUserId === "string" ? account.config.platformUserId.replace(/^@/, "").toLowerCase() : "";
  if ((ownUsername && handle?.toLowerCase() === ownUsername) || c.hidden || c.is_hidden || c.is_owner || author?.isOwner || (id && id === account.config.platformUserId) ||
      (self && (handle ?? author?.name)?.replace(/^@/, "").toLowerCase() === self)) return null;
  const remoteId = c.platformCommentId ?? c.comment_urn ?? c.comment_id ?? c.id;
  if (!remoteId) throw new Error("Missing comment id");
  const time = c.createdTime ?? c.timestamp ?? c.created_time ?? c.created_at ?? c.publishedAt ?? c.createdAt ?? c.created?.time;
  const likes = c.likeCount ?? c.like_count;
  return {
    kind, accountId: account.id, network: account.network, remoteId: String(remoteId), url: c.url ?? c.permalink ?? c.permalink_url ?? fallback,
    words: c.text ?? c.content ?? (typeof c.message === "string" ? c.message : c.message?.text) ?? null,
    author: { name: author?.name ?? c.authorName ?? null, handle: handle ?? null, url: author?.profileUrl ?? null, key: id ? `${account.network}:${id}` : null },
    publishedAt: time && Number.isFinite(+new Date(time)) ? new Date(time) : null,
    reach: likes !== undefined ? { likes } : null,
    ...(account.network === "linkedin" ? { keepHours: 48, nameHours: 24 } : {}),
  };
}

export async function comments(db: Db, read: Pages, service: ServiceId, account: AccountRow, accountId: string, fallback: string, add: (h: Heard) => void) {
  const network = account.network;
  async function thread(post: string, url: string, local: string | null, list: AsyncIterable<PublicComment> | PublicComment[], parent?: string) {
    for await (const c of list) {
      if (c.accountId && c.accountId !== accountId) continue;
      const item = publicItem(account, c, "comment", url);
      if (item) add({ ...item, postId: local, parent: { remote_id: parent ?? c.parentId ?? c.parent_id ?? post, url }, threadRoot: service === "zernio" ? post : null });
      if (Array.isArray(c.replies) && c.replies.length) await thread(post, url, local, c.replies, c.id);
      if (parent) continue;
      if (service === "zernio" && (c.repliesHasMore || (network === "tiktok" && c.replyCount))) {
        await thread(post, url, local, read<PublicComment>(`/inbox/comments/${segment(post)}`, { accountId, commentId: c.id }, "comments"), c.id);
      }
      if (service === "upload_post" && (["instagram", "linkedin", "youtube", "tiktok"].includes(network) || (network === "facebook" && c.comment_count))) {
        const comment_id = String(c.comment_urn ?? c.comment_id ?? c.id);
        await thread(post, url, local, upload(post, { comment_id }), comment_id);
      }
    }
  }
  function upload(post_id: string, extra = {}) {
    return read<PublicComment>("/api/uploadposts/comments", { user: String(account.config.profile), platform: network, post_id, ...extra }, "comments", "after");
  }
  if (service === "zernio") {
    // The list's since filter is on post creation. Old posts can receive new comments.
    for await (const p of read<Post & PublicComment>("/inbox/comments", { accountId, minComments: "1" }, "comments")) {
      if (p.isAd || (p.accountId && p.accountId !== accountId)) continue;
      const flat = !!p.platformCommentId;
      if (!flat && p.accountId !== accountId) continue;
      const id = flat ? p.platformPostId ?? p.postId : p.id;
      const local = id ? (await postsByRemote(db, account, [id])).get(id) ?? null : null;
      if (flat) {
        const item = publicItem(account, p, "comment", fallback);
        if (item) add({ ...item, postId: local, threadRoot: p.postId ?? null });
      } else {
        await thread(p.id, p.permalink ?? fallback, local, read<PublicComment>(`/inbox/comments/${segment(p.id)}`, { accountId }, "comments"));
      }
    }
    return;
  }
  // These services require a published post. Never source ids from other accounts or hand-entered links.
  const posts = await db.select({ id: postTargets.postId, stage: postTargets.stage, remoteId: postTargets.remoteId, url: postTargets.remoteUrl })
    .from(postTargets).where(and(eq(postTargets.accountId, account.id), eq(postTargets.service, service), eq(postTargets.state, "published")))
    .orderBy(desc(postTargets.publishedAt)).limit(20);
  for (const p of read.targets(posts)) {
    if (!p.remoteId) continue;
    if (service === "upload_post") await thread(p.remoteId, p.url || fallback, p.id, upload(p.remoteId));
    else if (typeof p.stage.servicePostId === "string") {
      const query = { network, include_replies: "true" };
      await thread(p.remoteId, p.url || fallback, p.id, read<PublicComment>(`/v1/posts/${segment(p.stage.servicePostId)}/replies`, query, "data"));
    }
  }
}
