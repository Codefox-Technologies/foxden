import type { AccountRow } from "@/lib/social/accounts";
import { SocialError, isSocialError } from "@/lib/social/errors";
import { socialRequest } from "@/lib/social/http";
import { KEY_KEEP_MS as SERVICE_KEY_KEEP_MS } from "@/lib/social/routes/service-kit";
import { PRACTICE_SERVICE_KEY } from "@/lib/social/routes/practice-service";
import { API as SERVICE_API, HOSTS as SERVICE_HOSTS } from "@/lib/social/routes/zernio";
import { API as OUTSTAND, outstand } from "@/lib/social/routes/outstand";
import { API as UPLOAD, uploadPost } from "@/lib/social/routes/upload-post";
import { isPersonKey, isServiceId, serviceOfAccount } from "@/lib/social/services";
import type { Heard, ReplyCtx } from "./types";
import { oldestFirst, sendFailure, thrownOutcome, type OwnReading } from "./reading";
import { OWN_WORDS } from "./words";
import { MESSAGE_INBOXES } from "./inboxes";
import { comments, publicItem, type PublicComment } from "./service-comments";
import { messages } from "./service-messages";
import { InboxLimit, pages } from "./service-pages";

const SERVICE_NAME = "Zernio";
export const SERVICE_OVERLAP_MS = 10 * 60_000;
type Stream = "comments" | "mentions" | "tags" | "messages" | "reviews";
type Account = Pick<AccountRow, "network" | "kind" | "config">;

/** The service may charge for X reads. A row enabled before X reading existed is not consent. */
export const needsXOptIn = (a: Pick<AccountRow, "network" | "route" | "config">) =>
  a.route === "service" && a.network === "x" && a.config.practice !== true;

export function serviceCapabilities(account: Account): readonly Stream[] {
  const { network, kind, config } = account;
  if (config.service !== undefined && !isServiceId(config.service)) return [];
  if (network === "linkedin" && kind !== "page") return [];
  const service = serviceOfAccount(account);
  if (service === "upload_post" && (typeof config.profile !== "string" || !config.profile || isPersonKey(config.profile))) return [];
  const streams: Stream[] = [];
  if (["instagram", "facebook", "threads", "linkedin", "x"].includes(network) ||
      (service !== "outstand" && ["youtube", "tiktok"].includes(network))) streams.push("comments");
  if (service === "upload_post" && network === "threads") streams.push("mentions");
  if (service === "zernio") {
    if (["linkedin", "instagram", "facebook"].includes(network)) streams.push("mentions", "tags");
    if (network === "google_business" || network === "facebook") streams.push("reviews");
  }
  if (network === "instagram" || (network === "facebook" && (service !== "upload_post" || config.pageId)) ||
      (network === "x" && service !== "upload_post")) streams.push("messages");
  return streams;
}

/** Search may have found the comment before the company's inbox verified it on the same network. */
export function canReplyByService(account: Account, mention: Pick<ReplyCtx["mention"], "kind" | "source" | "alsoOn" | "network" | "threadRoot">) {
  const own = mention.source === "own" || (mention.network === account.network && mention.alsoOn?.includes("own"));
  return !!own && mention.kind === "comment" && !!mention.threadRoot && mention.threadRoot !== "." && mention.threadRoot !== ".."
    && serviceOfAccount(account) === "zernio" && serviceCapabilities(account).includes("comments");
}

async function connection(db: Parameters<OwnReading["read"]>[0], account: AccountRow) {
  if (account.ownerId !== null || account.state !== "connected" || account.route !== "service" || account.config.practice || !serviceCapabilities(account).length) return null;
  const { chosenService } = await import("@/lib/social/service-accounts");
  const chosen = await chosenService(db);
  return chosen?.id === serviceOfAccount(account) && !chosen.practice && chosen.key && chosen.key !== PRACTICE_SERVICE_KEY ? chosen : null;
}

async function zernioKey(db: Parameters<OwnReading["read"]>[0], account: AccountRow) {
  const chosen = await connection(db, account);
  return chosen?.id === "zernio" ? chosen.key : null;
}

async function noZernio(db: Parameters<OwnReading["read"]>[0], account: { config: Record<string, unknown> }): Promise<SocialError> {
  const { chosenService, serviceChangedWords, SERVICE_REFUSE } = await import("@/lib/social/service-accounts");
  const chosen = await chosenService(db);
  return new SocialError("auth", chosen ? serviceChangedWords(serviceOfAccount(account), chosen.id) : SERVICE_REFUSE.noKey);
}

interface Review { id: string; accountId: string; text?: string; created: string; rating?: number; reviewer?: { name?: string }; reviewUrl?: string }
interface ServiceComment { id: string; platformCommentId?: string; permalink?: string; createdAt?: string }

export const serviceReader: OwnReading = {
  network: "any",
  readable(account) {
    if (serviceCapabilities(account).length) return "ok";
    return { state: "cannot_read", words: account.network === "linkedin" ? OWN_WORDS.linkedinProfile : OWN_WORDS.notRead };
  },
  async read(db, account, cursor) {
    if (needsXOptIn(account) && cursor.xOptIn !== true) throw new SocialError("refused", OWN_WORDS.readingOff);
    const chosen = await connection(db, account);
    if (!chosen) throw new SocialError("forbidden", OWN_WORDS.needsPermission);
    const { id, key } = chosen;
    const accountId = String(account.config.serviceAccountId ?? account.remoteId);
    if (!accountId || accountId.includes(",")) throw new SocialError("refused", OWN_WORDS.notRead);
    const fallback = MESSAGE_INBOXES[id];
    const heard = new Map<string, Heard>();
    const next = { ...cursor };
    const failed: string[] = [];
    const unfinished: string[] = [];
    let retryAfter: Date | undefined;
    // Tags arrive on the mentions endpoint. Give each independent stream its own overlap and failure boundary.
    for (const stream of serviceCapabilities(account)) {
      if (stream === "tags") continue;
      const progressKey = stream + "Progress";
      const saved = cursor[progressKey];
      delete next[progressKey];
      const read = id === "zernio" ? pages(SERVICE_API, SERVICE_HOSTS, `Bearer ${key}`, saved)
        : id === "outstand" ? pages(OUTSTAND, outstand.hosts, `Bearer ${key}`, saved) : pages(UPLOAD, uploadPost.hosts, `Apikey ${key}`, saved);
      const last = cursor[stream] ?? (stream === "comments" || stream === "mentions" ? cursor.since : null);
      const time = typeof last === "string" ? Date.parse(last) : NaN;
      const start = read.progress.start;
      const since = time <= start ? Math.max(0, time - SERVICE_OVERLAP_MS) : 0;
      const add = (h: Heard) => {
        if (h.publishedAt && +h.publishedAt < since) return;
        if (!heard.has(h.remoteId)) heard.set(h.remoteId, h);
      };
      try {
        if (stream === "comments") await comments(db, read, id, account, accountId, fallback, add);
        if (stream === "messages") await messages(read, id, account, accountId, since, add);
        if (stream === "mentions") {
          const threads = id === "upload_post";
          const query: Record<string, string> = threads ? { user: String(account.config.profile), limit: "25" } : { accountId };
          if (threads && since >= 1688540400000) query.since = String(Math.floor(since / 1000));
          const list = threads ? read<PublicComment>("/api/uploadposts/threads/mentions", query, "items", "after")
            : read<PublicComment>("/inbox/mentions", query, "mentions");
          for await (const m of list) {
            if (!threads && m.accountId !== accountId) continue;
            const item = publicItem(account, m, "addressed", fallback);
            if (item) add(item);
          }
        }
        if (stream === "reviews") {
          for await (const r of read<Review>("/inbox/reviews", { accountId }, "data")) {
            if (!r.id || r.accountId !== accountId) continue;
            if (!Number.isFinite(Date.parse(r.created))) throw new Error("Missing review time");
            add({ kind: "review", network: account.network, accountId: account.id, remoteId: r.id, url: r.reviewUrl ?? fallback,
              words: r.text ?? null, publishedAt: new Date(r.created), author: { name: r.reviewer?.name }, reach: r.rating ? { rating: r.rating } : null });
          }
        }
        next[stream] = new Date(start).toISOString();
      } catch (e) {
        // Never repeat a service error body in Sources. Even an error can contain private text.
        if (e instanceof InboxLimit || (isSocialError(e) && (e.kind === "transient" || e.kind === "rate_limited"))) {
          next[progressKey] = read.progress;
          unfinished.push(stream);
        } else failed.push(stream);
        if (isSocialError(e) && e.retryAfter && (!retryAfter || e.retryAfter > retryAfter)) retryAfter = e.retryAfter;
      }
    }
    const warning = [
      failed.length ? `Could not finish reading ${failed.join(", ")}. Check the service's inbox access and permissions.` : "",
      unfinished.length ? `Reading ${unfinished.join(", ")} will continue on the next run.` : "",
    ].filter(Boolean).join(" ") || undefined;
    return { heard: oldestFirst([...heard.values()]), cursor: next, warning, retryAfter };
  },
  async reply(db, account, r, t) {
    if (!canReplyByService(account, t.mention)) return { kind: "refused", detail: "Only comments on the company’s own posts can be answered here." };
    try {
      const zk = await zernioKey(db, account);
      if (!zk) throw await noZernio(db, account);
      const key = { key: zk };
      const post = t.mention.threadRoot;
      if (!post || post === "." || post === "..") return { kind: "refused", detail: `${SERVICE_NAME} did not say which post this comment is on.` };
      const res = await socialRequest({
        method: "POST",
        url: `${SERVICE_API}/inbox/comments/${encodeURIComponent(post)}`,
        headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json", "idempotency-key": t.key },
        body: JSON.stringify({ accountId: String(account.config.serviceAccountId ?? account.remoteId), commentId: t.mention.remoteId, message: r.text }),
        allow: SERVICE_HOSTS,
      });
      if (res.status !== 200 && res.status !== 201) return sendFailure(res, SERVICE_NAME);
      const c = res.json<{ comment?: ServiceComment } & Partial<ServiceComment>>();
      const made = c.comment ?? c;
      return { kind: "published", remoteId: made.platformCommentId ?? made.id ?? t.key, url: made.permalink ?? t.mention.url, at: made.createdAt ? new Date(made.createdAt) : new Date() };
    } catch (err) {
      return thrownOutcome(err);
    }
  },
  /** Within Zernio's day the same key is the same answer; after it, nobody can tell. */
  async find(db, account, t) {
    // After a switch the answer may be at Zernio and nothing may ask it: not known, never sent again with another key.
    if (!(await zernioKey(db, account))) return "cannot_tell";
    return Date.now() - t.firstAttemptAt.getTime() < SERVICE_KEY_KEEP_MS ? "absent" : "cannot_tell";
  },
};
