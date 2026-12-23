import { credentialsOf, saveCredentials } from "@/lib/social/accounts";
import { socialRequest, type SocialResponse } from "@/lib/social/http";
import { Unreadable } from "@/lib/social/routes";
import { authed, facetsOf as linkFacets, mentionDids, type BlueskyCredentials } from "@/lib/social/networks/bluesky.server";
import type { Heard } from "./types";
import { OK, oldestFirst, postsByRemote, readFailure, sendFailure, thrownOutcome, type OwnReading } from "./reading";

interface Author {
  did: string;
  handle: string;
  displayName?: string;
}
interface Ref {
  uri: string;
  cid: string;
}
interface PostRecord {
  text?: string;
  createdAt?: string;
  langs?: string[];
  reply?: { root: Ref; parent: Ref };
  facets?: Array<{ features?: Array<{ $type?: string; did?: string; uri?: string; tag?: string }> }>;
}
interface Notification {
  uri: string;
  cid: string;
  author: Author;
  reason: string;
  record: PostRecord;
  indexedAt: string;
}
interface PostView {
  uri: string;
  cid: string;
  author: Author;
  record: PostRecord;
  likeCount?: number;
  repostCount?: number;
  replyCount?: number;
}

/** 50 each. The newest seen becomes the cursor only once the old cursor is reached, so nothing is ever skipped. */
export const BLUESKY_PAGES = 10;
const postUrl = (uri: string, handle: string) => `https://bsky.app/profile/${handle}/post/${uri.split("/").pop() ?? ""}`;
const facetsOf = (r: PostRecord, type: string) => (r.facets ?? []).flatMap((f) => (f.features ?? []).filter((x) => x.$type === type));

function sessionOf(db: Parameters<OwnReading["read"]>[0], account: Parameters<OwnReading["read"]>[1]) {
  const creds = credentialsOf<BlueskyCredentials>(account);
  if (!creds) return null;
  return { creds, save: (c: BlueskyCredentials) => saveCredentials(db, account.id, c) };
}

async function okJson<T>(res: SocialResponse): Promise<T> {
  if (res.status !== 200) throw readFailure(res, "Bluesky");
  return res.json<T>();
}

function heardOf(p: { uri: string; author: Author; record: PostRecord; reach?: Record<string, number> | null }, kind: Heard["kind"], accountId: string, parent: PostView | null, postId: string | null): Heard {
  const r = p.record;
  return {
    kind,
    accountId,
    network: "bluesky",
    remoteId: p.uri,
    url: postUrl(p.uri, p.author.handle),
    words: r.text ?? null,
    lang: r.langs?.[0] ?? null,
    author: { name: p.author.displayName || null, handle: p.author.handle, url: `https://bsky.app/profile/${p.author.handle}`, key: `bluesky:${p.author.did}` },
    publishedAt: r.createdAt ? new Date(r.createdAt) : null,
    reach: p.reach ?? null,
    links: facetsOf(r, "app.bsky.richtext.facet#link").map((f) => f.uri!).filter(Boolean),
    mentions: facetsOf(r, "app.bsky.richtext.facet#mention").map((f) => ({ did: f.did ?? null })),
    tags: facetsOf(r, "app.bsky.richtext.facet#tag").map((f) => f.tag!).filter(Boolean),
    postId,
    parent: r.reply ? { remote_id: r.reply.parent.uri, url: parent ? postUrl(parent.uri, parent.author.handle) : postUrl(r.reply.parent.uri, p.author.handle), words: parent?.record.text ?? null, author_name: parent ? parent.author.displayName || parent.author.handle : null } : null,
    threadRoot: r.reply?.root.uri ?? p.uri,
  };
}

async function getPosts(ctx: NonNullable<ReturnType<typeof sessionOf>>, uris: readonly string[]): Promise<PostView[]> {
  const out: PostView[] = [];
  for (let i = 0; i < uris.length; i += 25) {
    const batch = uris.slice(i, i + 25);
    const res = await authed(ctx, (access) =>
      socialRequest({ method: "GET", url: `${ctx.creds.pds}/xrpc/app.bsky.feed.getPosts?${batch.map((u) => `uris=${encodeURIComponent(u)}`).join("&")}`, headers: { authorization: `Bearer ${access}` } }),
    );
    out.push(...(await okJson<{ posts: PostView[] }>(res)).posts);
  }
  return out;
}

export const blueskyReader: OwnReading = {
  network: "bluesky",
  readable: () => OK,
  async read(db, account, cursor) {
    const ctx = sessionOf(db, account);
    if (!ctx) throw new Unreadable();
    const seen = typeof cursor.seenAt === "string" ? cursor.seenAt : null;
    const resume = cursor.resume as { page: string; newest: string } | undefined;
    const fresh: Notification[] = [];
    let page = resume?.page;
    let reached = false;
    for (let n = 0; n < BLUESKY_PAGES; n++) {
      const q = `limit=50&reasons=reply&reasons=mention&reasons=quote${page ? `&cursor=${encodeURIComponent(page)}` : ""}`;
      const res = await authed(ctx, (access) => socialRequest({ method: "GET", url: `${ctx.creds.pds}/xrpc/app.bsky.notification.listNotifications?${q}`, headers: { authorization: `Bearer ${access}` } }));
      const body = await okJson<{ notifications: Notification[]; cursor?: string }>(res);
      const newer = body.notifications.filter((x) => !seen || x.indexedAt > seen);
      fresh.push(...newer);
      page = body.cursor;
      if (newer.length < body.notifications.length || !body.cursor || !body.notifications.length) {
        reached = true;
        break;
      }
    }
    const wanted = fresh.filter((x) => ["reply", "mention", "quote"].includes(x.reason) && x.author.did !== ctx.creds.did);
    const parents = new Map((await getPosts(ctx, [...new Set(wanted.map((x) => x.record.reply?.parent.uri).filter((u): u is string => !!u && u !== undefined))])).map((p) => [p.uri, p]));
    const posts = await postsByRemote(db, account, wanted.map((x) => x.record.reply?.root.uri));
    const heard = wanted.map((x) => heardOf(x, x.reason === "reply" ? "comment" : "addressed", account.id, parents.get(x.record.reply?.parent.uri ?? "") ?? null, posts.get(x.record.reply?.root.uri ?? "") ?? null));
    const newest = [resume?.newest, ...fresh.map((x) => x.indexedAt)].filter((x): x is string => !!x).sort().at(-1);
    // Stopped at the page limit: carry on from that page next time.
    const next = reached ? { ...cursor, seenAt: newest ?? seen ?? undefined, resume: undefined } : { ...cursor, resume: { page, newest } };
    return { heard: oldestFirst(heard), cursor: JSON.parse(JSON.stringify(next)) };
  },
  /** Under the key minted at release as its record key, so a second create under it is the same post. */
  async reply(db, account, r, t) {
    try {
      const ctx = sessionOf(db, account);
      if (!ctx) throw new Unreadable();
      const [p] = await getPosts(ctx, [t.mention.remoteId]);
      if (!p) return { kind: "not_found", detail: "Bluesky no longer has the post this answers." };
      const parent = { uri: p.uri, cid: p.cid };
      const root = p.record.reply?.root ?? parent;
      const facets = linkFacets(r.text, await mentionDids(r.text));
      const record = { $type: "app.bsky.feed.post", text: r.text, createdAt: new Date().toISOString(), reply: { root, parent }, ...(facets.length ? { facets } : {}) };
      const res = await authed(ctx, (access) =>
        socialRequest({
          method: "POST",
          url: `${ctx.creds.pds}/xrpc/com.atproto.repo.createRecord`,
          headers: { "content-type": "application/json", authorization: `Bearer ${access}` },
          body: JSON.stringify({ repo: ctx.creds.did, collection: "app.bsky.feed.post", rkey: t.key, validate: true, record }),
        }),
      );
      if (res.status === 200) {
        const uri = res.json<{ uri: string }>().uri;
        return { kind: "published", remoteId: uri, url: postUrl(uri, ctx.creds.handle), at: new Date() };
      }
      const out = sendFailure(res, "Bluesky");
      // A record already under this answer's key went through before: ask for it rather than claim it.
      if (out.kind === "refused" && /already exists|RecordAlreadyExists|conflict/i.test(out.detail)) {
        const found = await blueskyReader.find(db, account, t);
        return typeof found === "object" ? { kind: "published", ...found.found } : { kind: "in_doubt", detail: "Bluesky holds a post under this answer's key that could not be read back." };
      }
      return out;
    } catch (err) {
      return thrownOutcome(err);
    }
  },
  /** Bluesky answers by key: found or absent, unless the PDS is silent. */
  async find(db, account, t) {
    const ctx = sessionOf(db, account);
    if (!ctx) return "cannot_tell";
    const res = await authed(ctx, (access) =>
      socialRequest({ method: "GET", url: `${ctx.creds.pds}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(ctx.creds.did)}&collection=app.bsky.feed.post&rkey=${encodeURIComponent(t.key)}`, headers: { authorization: `Bearer ${access}` } }),
    );
    if (res.status === 200) {
      const rec = res.json<{ uri: string; value?: { createdAt?: string } }>();
      return { found: { remoteId: rec.uri, url: postUrl(rec.uri, ctx.creds.handle), at: rec.value?.createdAt ? new Date(rec.value.createdAt) : new Date() } };
    }
    if (res.status === 404) return "absent";
    if (res.status === 400) {
      try {
        if (res.json<{ error?: string }>().error === "RecordNotFound") return "absent";
      } catch {
      }
    }
    return "cannot_tell";
  },
  async again(db, account, remoteId) {
    const ctx = sessionOf(db, account);
    if (!ctx) return null;
    const [p] = await getPosts(ctx, [remoteId]);
    if (!p) return null;
    const parent = p.record.reply ? ((await getPosts(ctx, [p.record.reply.parent.uri]))[0] ?? null) : null;
    const posts = await postsByRemote(db, account, [p.record.reply?.root.uri]);
    return heardOf({ ...p, reach: { likes: p.likeCount ?? 0, reposts: p.repostCount ?? 0, replies: p.replyCount ?? 0 } }, p.record.reply ? "comment" : "addressed", account.id, parent, posts.get(p.record.reply?.root.uri ?? "") ?? null);
  },
};
