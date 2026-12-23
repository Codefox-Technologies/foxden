import { kindOfStatus, NO_FIGURES_ON_PLAN, SocialError } from "../errors";
import { JSON_HEADERS, socialRequest } from "../http";
import { NETWORKS } from "../networks";
import { counted, type Audience, type Found, type FiguresRead, type NetworkId, type Outcome, type Rendition, type TargetCtx, type VideoBytes } from "../networks/types";
import { isPersonKey, networksOf } from "../services";
import { contentOf, failure, figuresOf, outcomeOfError, pending, NO_AUDIENCE_ON_PLAN, pictureName, putVideo, refusedBy, unseenFound, videoSourceOf, documentOf, documentFileName, putDocument, type ConnectLink, type FigureRead, type PersonPlace, type ServiceAccount, type ServiceRoute, type ServiceTarget } from "./service-kit";

/**
 * Each shape is Outstand's documented one, unconfirmed until a live run. `Idempotency-Key: <target key>` is kept 24
 * hours and answered with the stored answer for the same body. The post's id is kept in the stage the moment it is
 * known, and from then on the post is read, never sent. Outstand has no profiles: a person's own accounts carry their
 * key as `tenant_id`.
 */
export const API = "https://api.outstand.so";
const HOSTS = ["https://api.outstand.so"] as const;
const ID = "outstand" as const;
const authed = (key: string, more: Record<string, string> = {}) => ({ authorization: `Bearer ${key}`, ...more });
const fail = (res: Parameters<typeof failure>[1], wrote: boolean) => failure(ID, res, wrote, { wait: ["idempotency_request_in_progress"] });

/** Where they differ from Growth's. */
const NETWORK: Partial<Record<NetworkId, string>> = { google_business: "google_business" };
const nameOf = (n: NetworkId): string => NETWORK[n] ?? n;
const networkOf = (name: string): NetworkId | null => (name === "tiktok-business" ? "tiktok" : (networksOf(ID).find((n) => nameOf(n) === name) ?? null));

async function checkKey(key: string): Promise<{ works: boolean; detail: string | null }> {
  const res = await socialRequest({ method: "GET", url: `${API}/v1/social-accounts?limit=1`, headers: authed(key), allow: HOSTS });
  if (res.status === 200) return { works: true, detail: null };
  if (res.status >= 500) throw new SocialError("transient", "Outstand did not answer.");
  return { works: false, detail: fail(res, false).detail || "Outstand did not accept this key." };
}

interface Listed {
  id: string;
  network: string;
  username?: string;
  nickname?: string;
  network_unique_id?: string;
  accountType?: string;
  isActive?: number | null;
  tenant_id?: string | null;
}

function asAccount(a: Listed): ServiceAccount | null {
  const network = networkOf(a.network);
  if (!network) return null;
  const handle = a.username ? (network === "instagram" || network === "x" || network === "tiktok" || network === "threads" ? `@${a.username.replace(/^@/, "")}` : a.username) : null;
  return {
    serviceId: a.id,
    network,
    kind: a.accountType === "page" || a.accountType === "organization" || network === "facebook" || network === "google_business" ? "page" : "profile",
    name: a.nickname || handle || a.id,
    url: null,
    needsReconnecting: a.isActive === 0,
    platformUserId: a.network_unique_id ?? null,
    person: isPersonKey(a.tenant_id) ? a.tenant_id! : null,
    config: {},
  };
}

async function listAccounts(key: string): Promise<ServiceAccount[]> {
  const out: ServiceAccount[] = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const res = await socialRequest({ method: "GET", url: `${API}/v1/social-accounts?limit=100&offset=${offset}`, headers: authed(key), allow: HOSTS });
    if (res.status !== 200) throw fail(res, false);
    const b = res.json<{ data?: Listed[]; total?: number }>();
    for (const a of b.data ?? []) {
      const acc = asAccount(a);
      if (acc) out.push(acc);
    }
    if (!b.data?.length || offset + 100 >= (b.total ?? 0)) break;
  }
  return out;
}

async function getAccount(key: string, t: ServiceTarget): Promise<ServiceAccount> {
  const res = await socialRequest({ method: "GET", url: `${API}/v1/social-accounts?id=${encodeURIComponent(t.serviceAccountId)}`, headers: authed(key), allow: HOSTS });
  if (res.status !== 200) throw fail(res, false);
  const listed = res.json<{ data?: Listed[] }>().data?.[0];
  const acc = listed ? asAccount(listed) : null;
  if (!acc) throw new SocialError("not_found", "Outstand no longer has this account.");
  if (acc.needsReconnecting) throw new SocialError("auth", "Outstand says this account is no longer active there: reconnect it at Outstand.");
  return acc;
}

type Stage = { media?: string[]; servicePostId?: string; video?: string; cover?: string; document?: string };

interface AccountResult {
  id: string;
  status?: string;
  error?: string | null;
  platformPostId?: string | null;
  platformPostUrl?: string | null;
  publishedAt?: string | null;
}
interface Post {
  id: string;
  scheduled?: boolean;
  socialAccounts?: AccountResult[];
}

function outcomeOf(post: Post, a: ServiceTarget, now: Date): Outcome {
  const mine = post.socialAccounts?.find((s) => s.id === a.serviceAccountId) ?? (post.socialAccounts?.length === 1 ? post.socialAccounts[0] : undefined);
  if (mine?.status === "published") {
    const id = mine.platformPostId ?? post.id;
    return { kind: "published", remoteId: id, url: mine.platformPostUrl || NETWORKS[a.network].postUrl(id, { handle: a.handle, remoteId: a.serviceAccountId }), at: mine.publishedAt ? new Date(mine.publishedAt) : now };
  }
  if (mine?.status === "failed") return refusedBy(ID, mine.error, /token|reconnect|expired|unauthori[sz]ed/i.test(mine.error ?? ""));
  if (mine?.status === "deleted") return refusedBy(ID, "The post was deleted from the network.");
  return pending(ID, now);
}

async function readPost(key: string, id: string): Promise<Post> {
  const res = await socialRequest({ method: "GET", url: `${API}/v1/posts/${encodeURIComponent(id)}`, headers: authed(key), allow: HOSTS });
  if (res.status !== 200) throw fail(res, false);
  return res.json<{ post: Post }>().post;
}

/** Never made twice. */
async function queueAgain(key: string, id: string, now: Date): Promise<void> {
  const res = await socialRequest({ method: "PATCH", url: `${API}/v1/posts/${encodeURIComponent(id)}`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ scheduledAt: now.toISOString().replace(/\.\d{3}Z$/, "Z") }), allow: HOSTS });
  if (res.status !== 200) throw fail(res, true);
}

/** The bytes go without the key. */
async function upload(key: string, file: { bytes: Uint8Array; mime: string }, i: number): Promise<{ url: string; filename: string }> {
  const filename = pictureName(file.mime, i);
  const asked = await socialRequest({ method: "POST", url: `${API}/v1/media/upload`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ filename, content_type: file.mime }), allow: HOSTS });
  if (asked.status !== 200 && asked.status !== 201) throw fail(asked, false);
  const { id, upload_url } = asked.json<{ data: { id: string; upload_url: string } }>().data;
  const put = await socialRequest({ method: "PUT", url: upload_url, headers: { "content-type": file.mime }, body: file.bytes, timeoutMs: 60_000 });
  if (put.status !== 200 && put.status !== 201) throw new SocialError(kindOfStatus(put.status, { wrote: false }), "Outstand's storage did not take the picture.");
  const confirmed = await socialRequest({ method: "POST", url: `${API}/v1/media/${encodeURIComponent(id)}/confirm`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ size: file.bytes.length }), allow: HOSTS });
  if (confirmed.status !== 200) throw fail(confirmed, false);
  return { url: confirmed.json<{ data: { url: string } }>().data.url, filename };
}

/** `cover` is at Outstand's own address, when the video has one. */
function blockOf(r: Rendition, cover: string | null = null): Record<string, unknown> | null {
  const v = r.video;
  if (r.network === "youtube") return { title: r.title ?? "", privacyStatus: v?.privacy ?? "public", ...(v?.short ? { isShort: true } : {}), ...(cover ? { thumbnailUrl: cover } : {}) };
  if (r.network === "pinterest") return { board_id: r.place ?? "", ...(r.title ? { title: r.title } : {}), ...(r.link ? { link: r.link } : {}) };
  if (r.network === "reddit") return { subreddit: (r.place ?? "").replace(/^r\//, ""), title: r.title ?? "" };
  // TikTok's default is a draft in the creator's inbox: a release in Growth publishes, so it is posted directly.
  if (r.network === "tiktok") return { postMode: "DIRECT_POST", ...(r.privacy ? { privacyLevel: r.privacy } : {}), ...(r.title && r.images.length ? { title: r.title } : {}) };
  // The title LinkedIn shows on the document.
  if (r.document && r.network === "linkedin") return { documentTitle: r.document.title };
  if (v && r.network === "instagram") return v.way === "story" ? { publishAsStory: true } : { shareToFeed: v.inFeed !== false, ...(cover ? { reelCoverUrl: cover } : v.coverAtMs !== null ? { reelThumbOffset: v.coverAtMs } : {}) };
  if (v && r.network === "facebook") return { ...(v.way === "reel" ? { publishAsReel: true } : v.way === "story" ? { publishAsStory: true } : {}), ...(cover && v.way !== "story" ? { videoCoverUrl: cover } : {}) };
  return null;
}

/** The bytes are streamed without the key. */
async function uploadVideo(key: string, media: VideoBytes, videoId: string): Promise<string> {
  const source = await media.video(videoId);
  const asked = await socialRequest({ method: "POST", url: `${API}/v1/media/upload`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ filename: "video.mp4", content_type: "video/mp4" }), allow: HOSTS });
  if (asked.status !== 200 && asked.status !== 201) throw fail(asked, false);
  const { id, upload_url } = asked.json<{ data: { id: string; upload_url: string } }>().data;
  await putVideo(upload_url, source);
  const confirmed = await socialRequest({ method: "POST", url: `${API}/v1/media/${encodeURIComponent(id)}/confirm`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ size: source.size }), allow: HOSTS });
  if (confirmed.status !== 200) throw fail(confirmed, false);
  return confirmed.json<{ data: { url: string } }>().data.url;
}

/**
 * Outstand reads a medium as a PDF by its address alone; any other address would post the file as a picture or a
 * video, so it is refused here.
 */
export const pdfAddress = (url: string): boolean => /\.pdf(?:$|[?#])|\/pdf|application\/pdf/i.test(url);

/** The bytes are streamed without the key. */
async function uploadDocument(key: string, media: VideoBytes | undefined, documentId: string, name: string): Promise<string> {
  const source = await documentOf(media, documentId);
  const asked = await socialRequest({ method: "POST", url: `${API}/v1/media/upload`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ filename: documentFileName(name), content_type: "application/pdf" }), allow: HOSTS });
  if (asked.status !== 200 && asked.status !== 201) throw fail(asked, false);
  const { id, upload_url } = asked.json<{ data: { id: string; upload_url: string } }>().data;
  await putDocument(upload_url, source);
  const confirmed = await socialRequest({ method: "POST", url: `${API}/v1/media/${encodeURIComponent(id)}/confirm`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ size: source.size }), allow: HOSTS });
  if (confirmed.status !== 200) throw fail(confirmed, false);
  const url = confirmed.json<{ data: { url: string } }>().data.url;
  if (!pdfAddress(url)) throw new SocialError("refused", "Outstand kept the PDF at an address that does not mark it as one, so LinkedIn would not show it as a document. Post it by hand, or through another service.");
  return url;
}

async function publish(key: string, a: ServiceTarget, r: Rendition, t: TargetCtx, bytesOf: (id: string) => Promise<{ bytes: Uint8Array; mime: string }>, now: Date = new Date(), videoOf?: VideoBytes): Promise<Outcome> {
  try {
    const stage = { ...t.stage } as Stage;
    if (stage.servicePostId) {
      const post = await readPost(key, stage.servicePostId);
      if (post.scheduled === false && !post.socialAccounts?.some((s) => s.status && s.status !== "pending")) await queueAgain(key, post.id, now);
      return outcomeOf(post, a, now);
    }
    // Outstand has no field for who can reply: never sent open to everyone instead.
    if (r.replies) return { kind: "refused", detail: "Outstand cannot set who can reply on X: choose Everyone, or post this one by hand." };
    if (r.images.length && !stage.media) {
      const urls = [];
      for (const [i, img] of r.images.entries()) urls.push((await upload(key, await bytesOf(img.imageId), i)).url);
      stage.media = urls;
      await t.saveStage(stage);
    }
    // Uploaded once, its address kept in the stage, so a retry never uploads it again.
    if (r.video && !stage.video) {
      const media = videoSourceOf(videoOf);
      // For a YouTube video, an Instagram reel and a Facebook video or reel.
      const takesCover = a.network === "youtube" || ((a.network === "instagram" || a.network === "facebook") && r.video.way !== "story");
      if (takesCover && r.video.coverImageId && stage.cover === undefined) {
        stage.cover = (await upload(key, await media.cover(r.video.coverImageId), 0)).url;
        await t.saveStage(stage);
      }
      stage.video = await uploadVideo(key, media, r.video.videoId);
      await t.saveStage(stage);
    }
    if (r.document && !stage.document) {
      stage.document = await uploadDocument(key, videoOf, r.document.documentId, r.document.name);
      await t.saveStage(stage);
    }
    const media = r.document
      ? [{ url: stage.document!, filename: documentFileName(r.document.name) }]
      : r.video
      ? [{ url: stage.video!, filename: "video.mp4", ...(r.video.alt ? { altText: r.video.alt } : {}) }]
      : (stage.media ?? []).map((url, i) => ({ url, filename: pictureName(r.images[i]?.type ?? "image/jpeg", i), ...(r.images[i]?.alt ? { altText: r.images[i]!.alt } : {}) }));
    const block = blockOf(r, stage.cover ?? null);
    const body = {
      // A story carries no words: Facebook's refuses any (400), Instagram's shows none.
      containers: [{ content: r.video?.way === "story" ? "" : contentOf(r), media }, ...(r.comment?.text ? [{ content: r.comment.text, media: [] }] : [])],
      accounts: [a.serviceAccountId],
      ...(block ? { [nameOf(a.network)]: block } : {}),
      // Asked only where the network would refuse the file as it is: Outstand bills it.
      ...(r.video?.process ? { processMedia: true } : {}),
    };
    const res = await socialRequest({ method: "POST", url: `${API}/v1/posts`, headers: authed(key, { ...JSON_HEADERS, "idempotency-key": t.key }), body: JSON.stringify(body), allow: HOSTS, timeoutMs: 60_000 });
    if (res.status === 200 || res.status === 201 || res.status === 202) {
      const post = res.json<{ post: Post }>().post;
      await t.saveStage({ ...stage, servicePostId: post.id });
      if (res.status === 202 || post.scheduled === false) await queueAgain(key, post.id, now);
      return outcomeOf(post, a, now);
    }
    const err = fail(res, true);
    return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
  } catch (err) {
    return outcomeOfError(err);
  }
}

async function find(key: string, a: ServiceTarget, t: Pick<TargetCtx, "stage" | "firstAttemptAt">, now: Date = new Date()): Promise<Found> {
  const id = (t.stage as Stage).servicePostId;
  if (!id) return unseenFound(t, now);
  try {
    const out = outcomeOf(await readPost(key, id), a, now);
    return out.kind === "published" ? { found: { remoteId: out.remoteId, url: out.url, at: out.at } } : "absent";
  } catch {
    return "cannot_tell";
  }
}

async function figures(key: string, a: ServiceTarget, reads: readonly FigureRead[]): Promise<FiguresRead> {
  const out: FiguresRead = new Map();
  const shown = NETWORKS[a.network].limits.figures;
  if (!shown.length) return out;
  for (const { remoteId, stage } of reads) {
    const id = (stage as Stage).servicePostId;
    if (!id) continue;
    const res = await socialRequest({ method: "GET", url: `${API}/v1/posts/${encodeURIComponent(id)}/analytics`, headers: authed(key), allow: HOSTS });
    if (res.status === 404) {
      out.set(remoteId, null);
      continue;
    }
    if (res.status === 402 || res.status === 403) throw new SocialError("forbidden", NO_FIGURES_ON_PLAN);
    if (res.status !== 200) throw fail(res, false);
    const mine = res.json<{ metrics_by_account?: Array<{ social_account?: { id?: string }; metrics?: Record<string, unknown> | null }> }>().metrics_by_account?.find((m) => m.social_account?.id === a.serviceAccountId);
    if (mine?.metrics) out.set(remoteId, figuresOf(a.network, mine.metrics, shown));
  }
  return out;
}

export const X_NOT_READ = "Through Outstand, every read of X's figures is paid from the company's X API allowance, so its followers are not read.";

/**
 * X is never asked: Outstand reads up to 500 of its posts for it, paid from the company's X API quota on every call.
 * 501 is a network with no account figures; 402 or 403 a plan or a key without `analytics:read`.
 */
async function audience(key: string, a: ServiceTarget, now: Date = new Date()): Promise<Audience> {
  if (a.network === "x") return { followers: null };
  const until = Math.floor(now.getTime() / 1000);
  const res = await socialRequest({ method: "GET", url: `${API}/v1/social-accounts/${encodeURIComponent(a.serviceAccountId)}/metrics?since=${until - 86_400}&until=${until}`, headers: authed(key), allow: HOSTS });
  if (res.status === 402 || res.status === 403) throw new SocialError("forbidden", NO_AUDIENCE_ON_PLAN);
  if (res.status === 501) return { followers: null };
  if (res.status !== 200) throw fail(res, false);
  const d = res.json<{ data?: { followers_count?: number; following_count?: number; posts_count?: number } }>().data;
  return { followers: counted(d?.followers_count), following: counted(d?.following_count), posts: counted(d?.posts_count) };
}

/** A person's own accounts carry their key as `tenant_id`. */
async function connectLink(key: string, opts: { person: PersonPlace | null; network: NetworkId | null; back: string }): Promise<ConnectLink> {
  if (!opts.network) return { error: "Choose the network to connect first." };
  const res = await socialRequest({ method: "POST", url: `${API}/v1/social-networks/${nameOf(opts.network)}/auth-url`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ ...(opts.person ? { tenant_id: opts.person.key } : {}), force_account_selection: true }), allow: HOSTS });
  if (res.status !== 200) throw fail(res, false);
  const url = res.json<{ data?: { auth_url?: string } }>().data?.auth_url;
  return url ? { url } : { error: "Outstand did not give a page to connect it on." };
}

async function boards(key: string, a: ServiceTarget): Promise<Array<{ id: string; name: string }>> {
  const res = await socialRequest({ method: "GET", url: `${API}/v1/pinterest/accounts/${encodeURIComponent(a.serviceAccountId)}/boards`, headers: authed(key), allow: HOSTS });
  if (res.status !== 200) throw fail(res, false);
  return (res.json<{ data?: Array<{ id: string; name?: string }> }>().data ?? []).map((b) => ({ id: String(b.id), name: b.name ?? String(b.id) }));
}

/** Outstand documents no call that disconnects an account, so a manager removes theirs there. */
async function removePerson(_key: string, person: PersonPlace): Promise<{ byHand: string }> {
  return { byHand: `Outstand keeps the accounts ${person.name} connected there, tagged ${person.key}: disconnect them in Outstand's dashboard.` };
}

export const outstand: ServiceRoute = { id: ID, hosts: HOSTS, checkKey, listAccounts, getAccount, publish, find, figures, audience, connectLink, connectsOneNetwork: true, boards, removePerson };
