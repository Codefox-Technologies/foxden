import { kindOfStatus, redact, SocialError } from "../errors";
import { JSON_HEADERS, socialRequest, type SocialResponse } from "../http";
import type { BytesOf } from "./bluesky.server";
import { counted, type Audience, type CommentCtx, type FigureId, type Figures, type FiguresRead, type Found, type Outcome, type Rendition, type TargetCtx } from "./types";

/** Held to Meta's own hosts; the Graph version is pinned (each lives at least two years). */
export const GRAPH_VERSION = "v27.0";
export const META_HOSTS = ["https://graph.facebook.com", "https://www.facebook.com"] as const;
export const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

export async function checkApp(input: { appId: string; appSecret: string }): Promise<{ works: boolean; detail: string | null }> {
  const q = new URLSearchParams({ client_id: input.appId, client_secret: input.appSecret, grant_type: "client_credentials" });
  const res = await socialRequest({ method: "GET", url: `${GRAPH}/oauth/access_token?${q.toString()}`, allow: META_HOSTS });
  if (res.status === 200) return { works: true, detail: null };
  let said = "";
  try {
    said = res.json<{ error?: { message?: string } }>().error?.message ?? "";
  } catch {
  }
  if (res.status >= 500) throw new SocialError("transient", "Meta did not answer.");
  return { works: false, detail: redact(said || "Meta does not know this app's id and secret.") };
}


export const DIALOG = `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`;

export interface MetaCredentials {
  /** A Page's token, made from a long-lived user token, has no end; for Instagram, the linked Page's. */
  pageToken: string;
  userToken?: string;
}

function failure(res: SocialResponse, wrote: boolean): SocialError {
  let said = "";
  let code = 0;
  let sub = 0;
  try {
    const e = res.json<{ error?: { message?: string; code?: number; error_subcode?: number } }>().error;
    said = e?.message ?? "";
    code = e?.code ?? 0;
    sub = e?.error_subcode ?? 0;
  } catch {
  }
  // A dead token is 190, a missing permission 10 or 200, too many calls 4, 17, 32, 341, 613, 80001 (a Page) or 80002
  // (Instagram).
  const kind = code === 190 ? "auth" : code === 10 || (code >= 200 && code < 300) ? "forbidden" : [4, 17, 32, 341, 613, 80001, 80002].includes(code) ? "rate_limited" : kindOfStatus(res.status, { wrote });
  return new SocialError(kind, redact(said || `Meta answered ${res.status}.`), kind === "rate_limited" ? new Date(Date.now() + 15 * 60_000) : undefined, code ? (sub ? `${code}/${sub}` : String(code)) : undefined);
}

const get = (url: string) => socialRequest({ method: "GET", url, allow: META_HOSTS });
const post = (url: string, body: Record<string, unknown>) => socialRequest({ method: "POST", url, headers: JSON_HEADERS, body: JSON.stringify(body), allow: META_HOSTS });

/** The long-lived one is about 60 days; the Page tokens made from it have no end. */
export async function exchange(input: { appId: string; appSecret: string; code: string; redirectUri: string }): Promise<string> {
  const q = new URLSearchParams({ client_id: input.appId, client_secret: input.appSecret, redirect_uri: input.redirectUri, code: input.code });
  const short = await get(`${GRAPH}/oauth/access_token?${q.toString()}`);
  if (short.status !== 200) throw failure(short, true);
  const token = short.json<{ access_token?: string }>().access_token;
  if (!token) throw new SocialError("auth", "Meta did not give a token.");
  const l = new URLSearchParams({ grant_type: "fb_exchange_token", client_id: input.appId, client_secret: input.appSecret, fb_exchange_token: token });
  const long = await get(`${GRAPH}/oauth/access_token?${l.toString()}`);
  if (long.status !== 200) throw failure(long, true);
  return long.json<{ access_token: string }>().access_token;
}

/** The CREATE_CONTENT task. */
export async function managedPages(userToken: string): Promise<Array<{ id: string; name: string; token: string; network: "facebook" | "instagram"; url: string | null }>> {
  const res = await get(`${GRAPH}/me/accounts?fields=id,name,access_token,tasks,link,instagram_business_account%7Bid,username%7D&limit=100&access_token=${encodeURIComponent(userToken)}`);
  if (res.status !== 200) throw failure(res, false);
  const out: Array<{ id: string; name: string; token: string; network: "facebook" | "instagram"; url: string | null }> = [];
  for (const p of res.json<{ data?: Array<{ id: string; name: string; access_token: string; tasks?: string[]; link?: string; instagram_business_account?: { id: string; username?: string } }> }>().data ?? []) {
    if (!(p.tasks ?? []).includes("CREATE_CONTENT")) continue;
    out.push({ id: p.id, name: p.name, token: p.access_token, network: "facebook", url: p.link ?? `https://www.facebook.com/${p.id}` });
    const ig = p.instagram_business_account;
    if (ig) out.push({ id: ig.id, name: ig.username ? `@${ig.username}` : `${p.name} on Instagram`, token: p.access_token, network: "instagram", url: ig.username ? `https://www.instagram.com/${ig.username}/` : null });
  }
  return out;
}

export async function identify(id: string, creds: MetaCredentials): Promise<{ name: string }> {
  const res = await get(`${GRAPH}/${encodeURIComponent(id)}?fields=name,username&access_token=${encodeURIComponent(creds.pageToken)}`);
  if (res.status !== 200) throw failure(res, false);
  const o = res.json<{ name?: string; username?: string }>();
  return { name: o.username ? `@${o.username}` : (o.name ?? id) };
}

/** Under the permissions connecting already asks. */
export async function audience(id: string, creds: MetaCredentials, network: "facebook" | "instagram"): Promise<Audience> {
  const fields = network === "instagram" ? "followers_count,follows_count,media_count" : "followers_count";
  const res = await get(`${GRAPH}/${encodeURIComponent(id)}?fields=${fields}&access_token=${encodeURIComponent(creds.pageToken)}`);
  if (res.status !== 200) throw failure(res, false);
  const o = res.json<{ followers_count?: number; follows_count?: number; media_count?: number }>();
  return { followers: counted(o.followers_count), following: counted(o.follows_count), posts: counted(o.media_count) };
}

async function uploadPhoto(pageId: string, token: string, file: { bytes: Uint8Array; mime: string }, alt: string): Promise<string> {
  const boundary = `growth${Math.random().toString(16).slice(2)}`;
  const enc = new TextEncoder();
  const field = (name: string, value: string) => enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  const head = enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="source"; filename="picture.jpg"\r\nContent-Type: ${file.mime}\r\n\r\n`);
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const parts = [field("published", "false"), field("alt_text_custom", alt), field("access_token", token), head, file.bytes, tail];
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    body.set(p, at);
    at += p.length;
  }
  const res = await socialRequest({ method: "POST", url: `${GRAPH}/${encodeURIComponent(pageId)}/photos`, headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body, allow: META_HOSTS, timeoutMs: 60_000 });
  if (res.status !== 200) throw failure(res, true);
  return res.json<{ id: string }>().id;
}

export async function publishPage(pageId: string, creds: MetaCredentials, r: Rendition, t: TargetCtx, bytesOf: BytesOf): Promise<Outcome> {
  try {
    const stage = { ...t.stage } as { photos?: string[] };
    if (r.images.length && !stage.photos) {
      const ids = [];
      for (const img of r.images) ids.push(await uploadPhoto(pageId, creds.pageToken, await bytesOf(img.imageId), img.alt));
      stage.photos = ids;
      await t.saveStage(stage);
    }
    const res = await post(`${GRAPH}/${encodeURIComponent(pageId)}/feed`, {
      message: r.text,
      ...(stage.photos?.length ? { attached_media: stage.photos.map((id) => ({ media_fbid: id })) } : r.link ? { link: r.link } : {}),
      access_token: creds.pageToken,
    });
    if (res.status !== 200) {
      const err = failure(res, true);
      return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    }
    const id = res.json<{ id: string }>().id;
    return { kind: "published", remoteId: id, url: `https://www.facebook.com/${id}`, at: new Date() };
  } catch (err) {
    if (err instanceof SocialError) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    throw err;
  }
}

/** Matched on the exact message, since the first attempt. */
export async function findPage(pageId: string, creds: MetaCredentials, r: Rendition, t: Pick<TargetCtx, "firstAttemptAt">): Promise<Found> {
  const since = Math.floor((t.firstAttemptAt.getTime() - 60_000) / 1000);
  const res = await get(`${GRAPH}/${encodeURIComponent(pageId)}/published_posts?since=${since}&fields=id,message,created_time,permalink_url&limit=50&access_token=${encodeURIComponent(creds.pageToken)}`);
  if (res.status !== 200) return "cannot_tell";
  const hit = (res.json<{ data?: Array<{ id: string; message?: string; created_time?: string; permalink_url?: string }> }>().data ?? []).find((p) => (p.message ?? "") === r.text);
  return hit ? { found: { remoteId: hit.id, url: hit.permalink_url ?? `https://www.facebook.com/${hit.id}`, at: hit.created_time ? new Date(hit.created_time) : new Date() } } : "absent";
}

/** 404, or its "does not exist" error 100. */
const goneAtMeta = (res: SocialResponse): boolean => {
  if (res.status === 404) return true;
  try {
    const e = res.json<{ error?: { code?: number; error_subcode?: number } }>().error;
    return e?.code === 100 && e.error_subcode === 33;
  } catch {
    return false;
  }
};

/** One Meta did not give (Meta renames them) is left out, never shown as 0. */
const given = (pairs: Array<[FigureId, number | undefined]>): Figures => Object.fromEntries(pairs.filter(([, v]) => typeof v === "number")) as Figures;

export async function pageFigures(creds: MetaCredentials, remoteIds: readonly string[]): Promise<FiguresRead> {
  const out: FiguresRead = new Map();
  for (const id of remoteIds) {
    const res = await get(`${GRAPH}/${encodeURIComponent(id)}?fields=insights.metric(post_media_view,post_total_media_view_unique),reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares&access_token=${encodeURIComponent(creds.pageToken)}`);
    if (goneAtMeta(res)) {
      out.set(id, null);
      continue;
    }
    if (res.status !== 200) throw failure(res, false);
    const p = res.json<{ insights?: { data?: Array<{ name: string; values?: Array<{ value: number }> }> }; reactions?: { summary?: { total_count?: number } }; comments?: { summary?: { total_count?: number } }; shares?: { count?: number } }>();
    const metric = (name: string) => p.insights?.data?.find((d) => d.name === name)?.values?.[0]?.value;
    out.set(id, given([["views", metric("post_media_view")], ["unique_views", metric("post_total_media_view_unique")], ["reactions", p.reactions?.summary?.total_count], ["comments", p.comments?.summary?.total_count], ["shares", p.shares?.count]]));
  }
  return out;
}

/** One older than this is made again. */
export const CONTAINER_TTL_MS = 24 * 3_600_000;

/** JPEG at Instagram's sizes. */
export type PublicPictures = (imageIds: readonly string[]) => Promise<string[]>;

async function status(containerId: string, token: string): Promise<string> {
  const res = await get(`${GRAPH}/${encodeURIComponent(containerId)}?fields=status_code&access_token=${encodeURIComponent(token)}`);
  if (res.status !== 200) throw failure(res, false);
  return res.json<{ status_code?: string }>().status_code ?? "IN_PROGRESS";
}

/**
 * The container is made once (its id kept in the stage at once), then published once. The job tries again in a minute
 * rather than sleep. Before publishing, the account's own allowance is read, and Growth waits rather than be refused.
 */
export async function publishInstagram(igId: string, creds: MetaCredentials, r: Rendition, t: TargetCtx, pictures: PublicPictures, now: Date = new Date()): Promise<Outcome> {
  try {
    let stage = { ...t.stage } as { container?: string; madeAt?: string };
    if (stage.container && stage.madeAt && now.getTime() - new Date(stage.madeAt).getTime() > CONTAINER_TTL_MS) {
      stage = {};
      await t.saveStage(stage);
    }
    if (!stage.container) {
      const urls = await pictures(r.images.map((i) => i.imageId));
      let container: string;
      if (urls.length === 1) {
        const res = await post(`${GRAPH}/${encodeURIComponent(igId)}/media`, { image_url: urls[0], caption: r.text, alt_text: r.images[0]!.alt, access_token: creds.pageToken });
        if (res.status !== 200) throw failure(res, true);
        container = res.json<{ id: string }>().id;
      } else {
        const children = [];
        for (const [i, url] of urls.entries()) {
          const res = await post(`${GRAPH}/${encodeURIComponent(igId)}/media`, { image_url: url, is_carousel_item: true, alt_text: r.images[i]!.alt, access_token: creds.pageToken });
          if (res.status !== 200) throw failure(res, true);
          children.push(res.json<{ id: string }>().id);
        }
        const res = await post(`${GRAPH}/${encodeURIComponent(igId)}/media`, { media_type: "CAROUSEL", children: children.join(","), caption: r.text, access_token: creds.pageToken });
        if (res.status !== 200) throw failure(res, true);
        container = res.json<{ id: string }>().id;
      }
      stage = { container, madeAt: now.toISOString() };
      await t.saveStage(stage);
    }
    const state = await status(stage.container!, creds.pageToken);
    if (state === "PUBLISHED") {
      const found = await findInstagram(igId, creds, { ...r }, { stage });
      if (typeof found === "object") return { kind: "published", ...found.found };
      // Published, and not matched among the latest posts: it may well be there. Not known, never made again.
      return { kind: "in_doubt", detail: "Instagram says this post's container is published, and it is not among the account's latest posts." };
    }
    if (state === "ERROR" || state === "EXPIRED") {
      await t.saveStage({});
      return { kind: state === "EXPIRED" ? "transient" : "refused", detail: state === "EXPIRED" ? "Instagram let the post's container expire; it is made again." : "Instagram could not take this picture." };
    }
    if (state !== "FINISHED") return { kind: "rate_limited", detail: "Instagram is still preparing the picture.", retryAfter: new Date(now.getTime() + 60_000) };
    const limit = await get(`${GRAPH}/${encodeURIComponent(igId)}/content_publishing_limit?fields=quota_usage,config&access_token=${encodeURIComponent(creds.pageToken)}`);
    if (limit.status === 200) {
      const l = limit.json<{ data?: Array<{ quota_usage?: number; config?: { quota_total?: number; quota_duration?: number } }> }>().data?.[0];
      if (l?.config?.quota_total !== undefined && (l.quota_usage ?? 0) >= l.config.quota_total) return { kind: "rate_limited", detail: "Instagram's allowance of posts for this account is used up for now.", retryAfter: new Date(now.getTime() + 3_600_000) };
    }
    const res = await post(`${GRAPH}/${encodeURIComponent(igId)}/media_publish`, { creation_id: stage.container, access_token: creds.pageToken });
    if (res.status !== 200) {
      const err = failure(res, true);
      return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    }
    const id = res.json<{ id: string }>().id;
    // It is published: nothing after this line may change that, a failed read of its address included.
    let permalink: string | undefined;
    try {
      const link = await get(`${GRAPH}/${encodeURIComponent(id)}?fields=permalink&access_token=${encodeURIComponent(creds.pageToken)}`);
      permalink = link.status === 200 ? link.json<{ permalink?: string }>().permalink : undefined;
    } catch {
      permalink = undefined;
    }
    return { kind: "published", remoteId: id, url: permalink ?? `https://www.instagram.com/`, at: now };
  } catch (err) {
    if (err instanceof SocialError) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    throw err;
  }
}

/** PUBLISHED is found; anything else is absent, and the same container is published (a container publishes once). */
export async function findInstagram(igId: string, creds: MetaCredentials, r: Rendition, t: Pick<TargetCtx, "stage">): Promise<Found> {
  const container = (t.stage as { container?: string }).container;
  if (!container) return "absent";
  let state: string;
  try {
    state = await status(container, creds.pageToken);
  } catch {
    return "cannot_tell";
  }
  if (state !== "PUBLISHED") return "absent";
  const res = await get(`${GRAPH}/${encodeURIComponent(igId)}/media?fields=id,caption,permalink,timestamp&limit=25&access_token=${encodeURIComponent(creds.pageToken)}`);
  if (res.status !== 200) return "cannot_tell";
  const hit = (res.json<{ data?: Array<{ id: string; caption?: string; permalink?: string; timestamp?: string }> }>().data ?? []).find((m) => (m.caption ?? "") === r.text);
  return hit ? { found: { remoteId: hit.id, url: hit.permalink ?? "https://www.instagram.com/", at: hit.timestamp ? new Date(hit.timestamp) : new Date() } } : "cannot_tell";
}

/** Up to 48 hours late. */
export async function instagramFigures(creds: MetaCredentials, remoteIds: readonly string[]): Promise<FiguresRead> {
  const out: FiguresRead = new Map();
  for (const id of remoteIds) {
    const res = await get(`${GRAPH}/${encodeURIComponent(id)}/insights?metric=views,reach,likes,comments,saved,shares&access_token=${encodeURIComponent(creds.pageToken)}`);
    if (goneAtMeta(res)) {
      out.set(id, null);
      continue;
    }
    if (res.status !== 200) throw failure(res, false);
    const data = res.json<{ data?: Array<{ name: string; values?: Array<{ value: number }> }> }>().data ?? [];
    const v = (name: string) => data.find((d) => d.name === name)?.values?.[0]?.value;
    out.set(id, given([["views", v("views")], ["reach", v("reach")], ["likes", v("likes")], ["comments", v("comments")], ["saves", v("saved")], ["shares", v("shares")]]));
  }
  return out;
}

/**
 * As the Page. Meta keeps no key: a comment in doubt is looked for by the same author since the first attempt, with
 * the exact words.
 */
export async function comment(creds: MetaCredentials, text: string, c: CommentCtx): Promise<Outcome> {
  try {
    const res = await post(`${GRAPH}/${encodeURIComponent(c.postRemoteId)}/comments`, { message: text, access_token: creds.pageToken });
    if (res.status !== 200) {
      const err = failure(res, true);
      return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    }
    const id = res.json<{ id: string }>().id;
    return { kind: "published", remoteId: id, url: `https://www.facebook.com/${encodeURIComponent(id)}`, at: new Date() };
  } catch (err) {
    if (err instanceof SocialError) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    throw err;
  }
}

/** The Page's id, or the Instagram username. */
export async function findComment(creds: MetaCredentials, text: string, c: Pick<CommentCtx, "postRemoteId" | "firstAttemptAt">, author: { id?: string; username?: string }): Promise<Found> {
  const res = await get(`${GRAPH}/${encodeURIComponent(c.postRemoteId)}/comments?fields=id,message,text,from,username,timestamp,created_time&limit=100&access_token=${encodeURIComponent(creds.pageToken)}`);
  if (res.status !== 200) return "cannot_tell";
  const since = c.firstAttemptAt.getTime() - 60_000;
  const hit = (res.json<{ data?: Array<{ id: string; message?: string; text?: string; from?: { id?: string }; username?: string; timestamp?: string; created_time?: string }> }>().data ?? []).find(
    (x) => ((x.message ?? x.text) === text) && (author.id ? x.from?.id === author.id : x.username === author.username) && new Date(x.created_time ?? x.timestamp ?? 0).getTime() >= since,
  );
  return hit ? { found: { remoteId: hit.id, url: `https://www.facebook.com/${encodeURIComponent(hit.id)}`, at: new Date(hit.created_time ?? hit.timestamp ?? Date.now()) } } : "absent";
}
