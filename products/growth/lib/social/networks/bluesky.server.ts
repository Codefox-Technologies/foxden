import { randomInt } from "node:crypto";
import { kindOfStatus, redact, SocialError } from "../errors";
import { JSON_HEADERS, socialRequest, type SocialResponse } from "../http";
import { bluesky } from "./bluesky";
import { blueskyMentions } from "../mentions";
import { URL_IN_TEXT } from "./measure";
import { counted, type Audience, type CommentCtx, type Figures, type Found, type Identity, type Outcome, type Rendition, type TargetCtx, type VideoBytes } from "./types";

/**
 * Any PDS, not only Bluesky's. The session is reused and refreshed: `createSession` is limited to 30 per 5 minutes
 * and 300 a day per account. A refused app password is `auth`. A post's record key is the target's own (a TID minted
 * at release), so the post exists at most once and `getRecord` says found or absent, always.
 */

export const APPVIEW = "https://public.api.bsky.app";
const PLC = "https://plc.directory";

export interface BlueskyCredentials {
  handle: string;
  did: string;
  pds: string;
  appPassword: string;
  accessJwt: string;
  refreshJwt: string;
}

export interface CredentialCtx<C> {
  creds: C;
  save(creds: C): Promise<void>;
}

const bare = (handle: string) => handle.trim().replace(/^@/, "").toLowerCase();

async function xrpcError(res: SocialResponse, wrote: boolean): Promise<SocialError> {
  let body: { error?: string; message?: string } = {};
  try {
    body = res.json();
  } catch {
  }
  const detail = redact(`${body.error ?? res.status}${body.message ? `: ${body.message}` : ""}`);
  // Bluesky says an expired session with a 400.
  if (body.error === "ExpiredToken" || body.error === "InvalidToken" || body.error === "AuthenticationRequired") return new SocialError("auth", detail, undefined, body.error);
  if (body.error === "AccountTakedown" || body.error === "AccountDeactivated") return new SocialError("forbidden", detail, undefined, body.error);
  const retry = res.headers["ratelimit-reset"] ? new Date(Number(res.headers["ratelimit-reset"]) * 1000) : undefined;
  return new SocialError(kindOfStatus(res.status, { wrote }), detail, retry, body.error);
}

async function get(url: string, opts: { bearer?: string; allow?: readonly string[] } = {}): Promise<SocialResponse> {
  return socialRequest({ method: "GET", url, headers: opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}, allow: opts.allow });
}

export async function resolveHandle(handle: string): Promise<string> {
  const res = await get(`${APPVIEW}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(bare(handle))}`, { allow: [APPVIEW] });
  if (res.status === 400) throw new SocialError("not_found", "Bluesky knows no account with that handle.");
  if (res.status !== 200) throw await xrpcError(res, false);
  const did = res.json<{ did?: string }>().did;
  if (!did || !/^did:(plc|web):[\w.:%-]+$/.test(did)) throw new SocialError("not_found", "Bluesky knows no account with that handle.");
  return did;
}

export interface HandleChoice {
  handle: string;
  name: string;
}

/** No session is needed. */
export async function searchHandles(q: string, limit = 8): Promise<HandleChoice[]> {
  const res = await get(`${APPVIEW}/xrpc/app.bsky.actor.searchActorsTypeahead?q=${encodeURIComponent(q)}&limit=${limit}`, { allow: [APPVIEW] });
  if (res.status !== 200) throw await xrpcError(res, false);
  return (res.json<{ actors?: Array<{ handle?: string; displayName?: string }> }>().actors ?? [])
    .filter((a): a is { handle: string; displayName?: string } => typeof a.handle === "string" && a.handle !== "handle.invalid")
    .map((a) => ({ handle: a.handle, name: a.displayName ?? "" }));
}

/** A did:web document is fetched from the host it names, through the guard. */
export async function pdsOf(did: string): Promise<string> {
  const url = did.startsWith("did:plc:") ? `${PLC}/${did}` : `https://${decodeURIComponent(did.slice("did:web:".length)).replace(/:/g, "/")}/.well-known/did.json`;
  const res = await get(url, did.startsWith("did:plc:") ? { allow: [PLC] } : {});
  if (res.status !== 200) throw new SocialError(res.status === 404 ? "not_found" : "transient", "The account's identity document could not be read.");
  const doc = res.json<{ service?: Array<{ id?: string; type?: string; serviceEndpoint?: string }> }>();
  const pds = doc.service?.find((s) => s.id === "#atproto_pds" || s.type === "AtprotoPersonalDataServer")?.serviceEndpoint;
  if (!pds) throw new SocialError("not_found", "The account's identity document names no server.");
  const origin = new URL(pds);
  if (origin.protocol !== "https:") throw new SocialError("refused", "The account's server is not on https.");
  return origin.origin;
}

async function createSession(pds: string, identifier: string, appPassword: string): Promise<{ did: string; handle: string; accessJwt: string; refreshJwt: string }> {
  const res = await socialRequest({ method: "POST", url: `${pds}/xrpc/com.atproto.server.createSession`, headers: JSON_HEADERS, body: JSON.stringify({ identifier, password: appPassword }) });
  if (res.status === 401) throw new SocialError("auth", "Bluesky did not accept that handle and app password.");
  if (res.status !== 200) throw await xrpcError(res, false);
  return res.json();
}

export async function signIn(handle: string, appPassword: string): Promise<{ identity: Identity; creds: BlueskyCredentials }> {
  const did = await resolveHandle(handle);
  const pds = await pdsOf(did);
  const session = await createSession(pds, did, appPassword.trim());
  if (session.did !== did) throw new SocialError("auth", "The server signed in a different account from the handle given.");
  const creds: BlueskyCredentials = { handle: session.handle, did, pds, appPassword: appPassword.trim(), accessJwt: session.accessJwt, refreshJwt: session.refreshJwt };
  return { identity: await profileOf(creds), creds };
}

async function profileOf(creds: Pick<BlueskyCredentials, "did" | "handle" | "pds">): Promise<Identity> {
  const res = await get(`${APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(creds.did)}`, { allow: [APPVIEW] });
  const profile = res.status === 200 ? res.json<{ handle?: string; displayName?: string }>() : {};
  const handle = profile.handle ?? creds.handle;
  return { remoteId: creds.did, handle: `@${handle}`, displayName: profile.displayName ?? "", profileUrl: `https://bsky.app/profile/${handle}`, server: creds.pds };
}

async function refresh(ctx: CredentialCtx<BlueskyCredentials>): Promise<void> {
  const c = ctx.creds;
  const res = await socialRequest({ method: "POST", url: `${c.pds}/xrpc/com.atproto.server.refreshSession`, headers: { authorization: `Bearer ${c.refreshJwt}` } });
  let next: { accessJwt: string; refreshJwt: string };
  if (res.status === 200) next = res.json();
  else {
    const err = await xrpcError(res, false);
    if (err.kind !== "auth" && res.status !== 400) throw err;
    next = await createSession(c.pds, c.did, c.appPassword);
  }
  ctx.creds = { ...c, accessJwt: next.accessJwt, refreshJwt: next.refreshJwt };
  await ctx.save(ctx.creds);
}

/** Refreshed once when the session has ended. */
export async function authed(ctx: CredentialCtx<BlueskyCredentials>, call: (access: string) => Promise<SocialResponse>): Promise<SocialResponse> {
  const first = await call(ctx.creds.accessJwt);
  if (first.status !== 400 && first.status !== 401) return first;
  const err = await xrpcError(first, false);
  if (err.kind !== "auth") return first;
  await refresh(ctx);
  return call(ctx.creds.accessJwt);
}

export async function identify(ctx: CredentialCtx<BlueskyCredentials>): Promise<Identity> {
  await refresh(ctx);
  return profileOf(ctx.creds);
}

export async function audience(did: string): Promise<Audience> {
  const res = await get(`${APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`, { allow: [APPVIEW] });
  if (res.status !== 200) throw await xrpcError(res, false);
  const p = res.json<{ followersCount?: number; followsCount?: number; postsCount?: number }>();
  return { followers: counted(p.followersCount), following: counted(p.followsCount), posts: counted(p.postsCount) };
}

const TID_CHARS = "234567abcdefghijklmnopqrstuvwxyz";
/** Each key takes a later microsecond. */
let lastMicros = 0;
/** 10 bits, so two workers minting in the same microsecond still differ. */
const CLOCK_ID = BigInt(randomInt(1024));
/** 53 bits of microseconds and 10 of a clock id, in Bluesky's sortable base 32. */
export function mintTid(now: number = Date.now()): string {
  lastMicros = Math.max(now * 1000, lastMicros + 1);
  let n = (BigInt(lastMicros) << 10n) | CLOCK_ID;
  let out = "";
  for (let i = 0; i < 13; i++) {
    out = TID_CHARS[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out;
}

const utf8 = (s: string) => new TextEncoder().encode(s).length;
const HASHTAG = /(^|\s)#([^\s#.,;:!?()[\]{}"']{1,64})/gu;

/** 300 graphemes hold fewer. */
const MENTIONS_MAX = 30;

/**
 * A handle no account has stays plain text; any other failure is thrown, so the post is tried again rather than sent
 * without its link.
 */
export async function mentionDids(text: string): Promise<Map<string, string>> {
  const handles = [...new Set(blueskyMentions(text).map((m) => m.handle.toLowerCase()))].slice(0, MENTIONS_MAX);
  const found = await Promise.all(
    handles.map(async (handle) => {
      try {
        return [handle, await resolveHandle(handle)] as const;
      } catch (err) {
        if (err instanceof SocialError && err.kind === "not_found") return null;
        throw err;
      }
    }),
  );
  return new Map(found.filter((f) => f !== null));
}

/** Each with its UTF-8 byte offsets. */
export function facetsOf(text: string, dids: ReadonlyMap<string, string> = new Map()): Array<Record<string, unknown>> {
  const facets: Array<Record<string, unknown>> = [];
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const start = utf8(text.slice(0, m.index));
    facets.push({ index: { byteStart: start, byteEnd: start + utf8(m[0]) }, features: [{ $type: "app.bsky.richtext.facet#link", uri: m[0] }] });
  }
  for (const m of text.matchAll(HASHTAG)) {
    const at = m.index + m[1]!.length;
    const start = utf8(text.slice(0, at));
    facets.push({ index: { byteStart: start, byteEnd: start + utf8(`#${m[2]}`) }, features: [{ $type: "app.bsky.richtext.facet#tag", tag: m[2] }] });
  }
  for (const { at, handle } of blueskyMentions(text)) {
    const did = dids.get(handle.toLowerCase());
    if (!did) continue;
    const start = utf8(text.slice(0, at));
    facets.push({ index: { byteStart: start, byteEnd: start + utf8(`@${handle}`) }, features: [{ $type: "app.bsky.richtext.facet#mention", did }] });
  }
  return facets.sort((a, b) => (a.index as { byteStart: number }).byteStart - (b.index as { byteStart: number }).byteStart);
}

export type BytesOf = (imageKey: string) => Promise<{ bytes: Uint8Array; mime: string }>;

async function uploadBlob(ctx: CredentialCtx<BlueskyCredentials>, file: { bytes: Uint8Array; mime: string }): Promise<Record<string, unknown>> {
  const res = await authed(ctx, (access) =>
    socialRequest({ method: "POST", url: `${ctx.creds.pds}/xrpc/com.atproto.repo.uploadBlob`, headers: { authorization: `Bearer ${access}`, "content-type": file.mime }, body: file.bytes, timeoutMs: 60_000 }),
  );
  if (res.status !== 200) throw await xrpcError(res, true);
  return res.json<{ blob: Record<string, unknown> }>().blob;
}

const postUri = (did: string, rkey: string) => `at://${did}/app.bsky.feed.post/${rkey}`;

/** The pictures' blob refs are kept in the target's stage, so a retry does not upload them again. */
export async function publish(ctx: CredentialCtx<BlueskyCredentials>, r: Rendition, t: TargetCtx, bytesOf: BytesOf, now: Date = new Date(), videoOf?: VideoBytes): Promise<Outcome> {
  try {
    const stage = { ...t.stage } as { blobs?: Record<string, unknown>[]; thumb?: Record<string, unknown> | null; video?: Record<string, unknown> };
    // Uploaded once, streamed, its ref kept in the stage.
    if (r.video && !stage.video) {
      if (!videoOf) return { kind: "refused", detail: "The post's video could not be read." };
      const source = await videoOf.video(r.video.videoId);
      const res = await authed(ctx, (access) =>
        socialRequest({ method: "POST", url: `${ctx.creds.pds}/xrpc/com.atproto.repo.uploadBlob`, headers: { authorization: `Bearer ${access}`, "content-type": "video/mp4" }, body: { length: source.size, chunks: () => source.chunks() }, timeoutMs: 25 * 60_000 }),
      );
      if (res.status !== 200) throw await xrpcError(res, false);
      stage.video = res.json<{ blob: Record<string, unknown> }>().blob;
      await t.saveStage(stage);
    }
    if (r.images.length && !stage.blobs) {
      const blobs = [];
      for (const img of r.images) blobs.push(await uploadBlob(ctx, await bytesOf(img.imageId)));
      stage.blobs = blobs;
      await t.saveStage(stage);
    }
    if (!r.video && !r.images.length && r.card?.image && stage.thumb === undefined) {
      stage.thumb = await uploadBlob(ctx, await bytesOf(r.card.image));
      await t.saveStage(stage);
    }
    const embed = r.video
      ? { $type: "app.bsky.embed.video", video: stage.video, aspectRatio: { width: r.video.width, height: r.video.height }, ...(r.video.alt ? { alt: r.video.alt } : {}) }
      : r.images.length
      ? { $type: "app.bsky.embed.images", images: r.images.map((img, i) => ({ alt: img.alt, image: stage.blobs![i], aspectRatio: { width: img.width, height: img.height } })) }
      : r.card
        ? { $type: "app.bsky.embed.external", external: { uri: r.card.url, title: r.card.title, description: r.card.description, ...(stage.thumb ? { thumb: stage.thumb } : {}) } }
        : undefined;
    const facets = facetsOf(r.text, await mentionDids(r.text));
    // A thread's later part replies to the one before, under the first.
    const ref = (p: { id: string; cid?: string }) => strongRef(ctx, { postRemoteId: p.id, postStage: p.cid ? { cid: p.cid } : {} });
    const reply = t.replyTo ? { root: await ref(t.replyTo.root), parent: await ref(t.replyTo.parent) } : null;
    const record = { $type: "app.bsky.feed.post", text: r.text, createdAt: now.toISOString(), ...(reply ? { reply } : {}), ...(r.langs.length ? { langs: r.langs.slice(0, 3) } : {}), ...(facets.length ? { facets } : {}), ...(embed ? { embed } : {}) };
    const res = await authed(ctx, (access) =>
      socialRequest({
        method: "POST",
        url: `${ctx.creds.pds}/xrpc/com.atproto.repo.createRecord`,
        headers: { ...JSON_HEADERS, authorization: `Bearer ${access}` },
        body: JSON.stringify({ repo: ctx.creds.did, collection: "app.bsky.feed.post", rkey: t.key, validate: true, record }),
      }),
    );
    if (res.status === 200) {
      const { uri, cid } = res.json<{ uri: string; cid?: string }>();
      // A first comment names the post by uri and cid.
      if (cid) await t.saveStage({ ...stage, cid });
      return { kind: "published", remoteId: uri, url: bluesky.postUrl(uri, { handle: ctx.creds.handle, remoteId: ctx.creds.did }), at: now };
    }
    const err = await xrpcError(res, true);
    // A record already under our key is a create that went through before: claimed only when it holds our words.
    if (err.kind === "refused" && /already exists|RecordAlreadyExists|conflict/i.test(err.detail)) {
      const found = await find(ctx, t, r.text);
      if (typeof found === "object") return { kind: "published", ...found.found };
      // It cannot be read back as ours: not known, never "did not go".
      return { kind: "in_doubt", detail: "Bluesky holds a post under this post's key that could not be read back." };
    }
    return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
  } catch (err) {
    if (err instanceof SocialError) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    throw err;
  }
}

export async function find(ctx: CredentialCtx<BlueskyCredentials>, t: Pick<TargetCtx, "key">, text?: string): Promise<Found> {
  const c = ctx.creds;
  const res = await authed(ctx, (access) =>
    get(`${c.pds}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(c.did)}&collection=app.bsky.feed.post&rkey=${encodeURIComponent(t.key)}`, { bearer: access }),
  );
  if (res.status === 200) {
    const rec = res.json<{ uri: string; value?: { createdAt?: string; text?: string } }>();
    if (text !== undefined && rec.value?.text !== text) return "cannot_tell";
    return { found: { remoteId: rec.uri, url: bluesky.postUrl(rec.uri, { handle: c.handle, remoteId: c.did }), at: rec.value?.createdAt ? new Date(rec.value.createdAt) : new Date() } };
  }
  if (res.status === 400 || res.status === 404) {
    const body = (() => {
      try {
        return res.json<{ error?: string }>();
      } catch {
        return {};
      }
    })();
    if (res.status === 404 || body.error === "RecordNotFound") return "absent";
  }
  return "cannot_tell";
}

export async function figures(remoteIds: readonly string[]): Promise<Map<string, Figures>> {
  const out = new Map<string, Figures>();
  for (let i = 0; i < remoteIds.length; i += 25) {
    const batch = remoteIds.slice(i, i + 25);
    const res = await get(`${APPVIEW}/xrpc/app.bsky.feed.getPosts?${batch.map((u) => `uris=${encodeURIComponent(u)}`).join("&")}`, { allow: [APPVIEW] });
    if (res.status !== 200) throw await xrpcError(res, false);
    for (const p of res.json<{ posts: Array<{ uri: string; likeCount?: number; repostCount?: number; replyCount?: number; quoteCount?: number; bookmarkCount?: number }> }>().posts) {
      out.set(p.uri, { likes: p.likeCount ?? 0, reposts: p.repostCount ?? 0, replies: p.replyCount ?? 0, quotes: p.quoteCount ?? 0, saves: p.bookmarkCount ?? 0 });
    }
  }
  return out;
}

export { postUri };

/** A post's record key from its at:// uri. */
const rkeyOf = (uri: string) => uri.split("/").pop() ?? "";

/** From the publish's stage, else read back once by its record key. */
async function strongRef(ctx: CredentialCtx<BlueskyCredentials>, c: Pick<CommentCtx, "postRemoteId" | "postStage">): Promise<{ uri: string; cid: string }> {
  const kept = c.postStage.cid;
  if (typeof kept === "string" && kept) return { uri: c.postRemoteId, cid: kept };
  const res = await authed(ctx, (access) =>
    get(`${ctx.creds.pds}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(ctx.creds.did)}&collection=app.bsky.feed.post&rkey=${encodeURIComponent(rkeyOf(c.postRemoteId))}`, { bearer: access }),
  );
  if (res.status !== 200) throw await xrpcError(res, false);
  const rec = res.json<{ uri: string; cid: string }>();
  return { uri: rec.uri, cid: rec.cid };
}

/** Under the comment's own record key, so it exists at most once and `findComment` says found or absent, always. */
export async function comment(ctx: CredentialCtx<BlueskyCredentials>, text: string, c: CommentCtx, now: Date = new Date()): Promise<Outcome> {
  try {
    const ref = await strongRef(ctx, c);
    const facets = facetsOf(text, await mentionDids(text));
    const record = { $type: "app.bsky.feed.post", text, createdAt: now.toISOString(), reply: { root: ref, parent: ref }, ...(facets.length ? { facets } : {}) };
    const res = await authed(ctx, (access) =>
      socialRequest({
        method: "POST",
        url: `${ctx.creds.pds}/xrpc/com.atproto.repo.createRecord`,
        headers: { ...JSON_HEADERS, authorization: `Bearer ${access}` },
        body: JSON.stringify({ repo: ctx.creds.did, collection: "app.bsky.feed.post", rkey: c.key, validate: true, record }),
      }),
    );
    if (res.status === 200) {
      const uri = res.json<{ uri: string }>().uri;
      return { kind: "published", remoteId: uri, url: bluesky.postUrl(uri, { handle: ctx.creds.handle, remoteId: ctx.creds.did }), at: now };
    }
    const err = await xrpcError(res, true);
    if (err.kind === "refused" && /already exists|RecordAlreadyExists|conflict/i.test(err.detail)) {
      const found = await find(ctx, { key: c.key }, text);
      if (typeof found === "object") return { kind: "published", ...found.found };
      return { kind: "in_doubt", detail: "Bluesky holds a comment under this comment's key that could not be read back." };
    }
    return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
  } catch (err) {
    if (err instanceof SocialError) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    throw err;
  }
}

export const findComment = (ctx: CredentialCtx<BlueskyCredentials>, text: string, c: Pick<CommentCtx, "key">): Promise<Found> => find(ctx, { key: c.key }, text);
