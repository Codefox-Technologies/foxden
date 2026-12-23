import { kindOfStatus, NO_FIGURES_ON_PLAN, SocialError } from "../errors";
import { JSON_HEADERS, socialRequest } from "../http";
import { NETWORKS } from "../networks";
import { counted, type Audience, type Found, type FiguresRead, type NetworkId, type Outcome, type Rendition, type TargetCtx, type VideoBytes } from "../networks/types";
import { isPersonKey, networksOf } from "../services";
import { contentOf, failure, figuresOf, outcomeOfError, pending, NO_AUDIENCE_ON_PLAN, pictureName, putVideo, refusedBy, unseenFound, videoSourceOf, documentOf, documentFileName, putDocument, type ConnectLink, type FigureRead, type PersonPlace, type ServiceAccount, type ServiceRoute, type ServiceTarget } from "./service-kit";

/**
 * Each shape is the documented one, unconfirmed until a live run. One call per target, so each keeps its own state
 * and key: `Idempotency-Key: <target key>`, kept 24 hours, a repeat answered with the post it made, whatever the
 * body. Growth never lets it schedule. Only the service's own host gets the key.
 */
export const API = "https://zernio.com/api/v1";
export const HOSTS = ["https://zernio.com"] as const;
const ID = "zernio" as const;

/** Where they differ from Growth's. */
const PLATFORM: Partial<Record<NetworkId, string>> = { x: "twitter", google_business: "googlebusiness" };
const platformOf = (n: NetworkId): string => PLATFORM[n] ?? n;
const networkOf = (p: string): NetworkId | null => networksOf(ID).find((n) => platformOf(n) === p) ?? null;

const authed = (key: string, more: Record<string, string> = {}) => ({ authorization: `Bearer ${key}`, ...more });
const RECONNECT = ["ACCOUNT_DISCONNECTED", "account_not_found", "account_disconnected", "reconnect_required", "token_refresh_failed", "linkedin_reconnect_required"] as const;
const WAIT = ["idempotency_conflict"] as const;
const fail = (res: Parameters<typeof failure>[1], wrote: boolean) => failure(ID, res, wrote, { reconnect: RECONNECT, wait: WAIT });

async function checkKey(key: string): Promise<{ works: boolean; detail: string | null }> {
  const res = await socialRequest({ method: "GET", url: `${API}/accounts?limit=1`, headers: authed(key), allow: HOSTS });
  if (res.status === 200) return { works: true, detail: null };
  if (res.status >= 500) throw new SocialError("transient", "The posting service did not answer.");
  const s = fail(res, false);
  return { works: false, detail: s.detail || "The posting service did not accept this key." };
}

interface Listed {
  _id: string;
  platform: string;
  profileId?: string | { _id?: string };
  username?: string;
  displayName?: string;
  platformUserId?: string;
  profileUrl?: string;
  isActive?: boolean;
  needsReconnection?: boolean;
  metadata?: { organizationInfo?: { vanityName?: string } };
}

const PAGES: readonly NetworkId[] = ["facebook", "google_business", "telegram", "discord", "slack"];

function asAccount(a: Listed, people: ReadonlyMap<string, string>): ServiceAccount | null {
  const network = networkOf(a.platform);
  if (!network) return null;
  // LinkedIn says an organization by its organization facts; a Facebook account is always a Page.
  const kind = PAGES.includes(network) || (network === "linkedin" && a.metadata?.organizationInfo) ? "page" : "profile";
  const name = a.displayName || (a.username ? (network === "instagram" || network === "x" || network === "tiktok" ? `@${a.username}` : a.username) : a._id);
  const profile = typeof a.profileId === "string" ? a.profileId : (a.profileId?._id ?? null);
  return {
    serviceId: a._id,
    network,
    kind,
    name,
    url: a.profileUrl ?? null,
    needsReconnecting: Boolean(a.needsReconnection) || a.isActive === false,
    platformUserId: a.platformUserId ?? null,
    person: profile ? (people.get(profile) ?? null) : null,
    config: profile ? { profile } : {},
  };
}

type ProfileRow = { _id: string; externalId?: string | null; isDefault?: boolean };

/**
 * Page by page: a person's profile past the first page read as the company's would offer their own accounts to the
 * managers. The `profiles` list's shape is unconfirmed.
 */
async function allProfiles(key: string): Promise<ProfileRow[]> {
  const out: ProfileRow[] = [];
  for (let skip = 0; skip < 5000; skip += 100) {
    const res = await socialRequest({ method: "GET", url: `${API}/profiles?limit=100&skip=${skip}`, headers: authed(key), allow: HOSTS });
    if (res.status !== 200) throw fail(res, false);
    const page = res.json<{ profiles?: ProfileRow[] }>().profiles ?? [];
    out.push(...page);
    if (page.length < 100) break;
  }
  return out;
}

async function peopleProfiles(key: string): Promise<Map<string, string>> {
  return new Map((await allProfiles(key)).filter((p) => isPersonKey(p.externalId)).map((p) => [p._id, p.externalId!]));
}

async function listAccounts(key: string): Promise<ServiceAccount[]> {
  const people = await peopleProfiles(key);
  const out: ServiceAccount[] = [];
  for (let page = 1; page <= 20; page++) {
    const res = await socialRequest({ method: "GET", url: `${API}/accounts?status=connected&limit=100&page=${page}`, headers: authed(key), allow: HOSTS });
    if (res.status !== 200) throw fail(res, false);
    const b = res.json<{ accounts?: Listed[]; pagination?: { page?: number; pages?: number } }>();
    for (const a of b.accounts ?? []) {
      const acc = asAccount(a, people);
      if (acc) out.push(acc);
    }
    if (!b.pagination?.pages || page >= b.pagination.pages) break;
  }
  return out;
}

async function getAccount(key: string, t: ServiceTarget): Promise<ServiceAccount> {
  const res = await socialRequest({ method: "GET", url: `${API}/accounts/${encodeURIComponent(t.serviceAccountId)}`, headers: authed(key), allow: HOSTS });
  if (res.status !== 200) throw fail(res, false);
  const b = res.json<{ account?: Listed } & Listed>();
  const acc = asAccount(b.account ?? b, new Map());
  if (!acc) throw new SocialError("not_found", "Zernio no longer has this account.");
  if (acc.needsReconnecting) throw new SocialError("auth", "Zernio says this account needs reconnecting there.");
  return acc;
}

/** Kept the moment the service names it; `sent`, a TikTok line's mark, saved just before its first POST. */
type Stage = { media?: string[]; servicePostId?: string; video?: string; cover?: string; document?: string; sent?: true; partMedia?: string[][] };

interface PlatformResult {
  platform?: string;
  accountId?: string;
  status?: string;
  platformPostId?: string;
  platformPostUrl?: string;
  publishedAt?: string;
  errorMessage?: string;
  errorCategory?: string;
}
interface ServicePost {
  _id: string;
  status?: string;
  platforms?: PlatformResult[];
}

function outcomeOf(post: ServicePost, serviceAccountId: string, now: Date): Outcome {
  const p = post.platforms?.find((x) => x.accountId === serviceAccountId) ?? (post.platforms?.length === 1 ? post.platforms[0] : undefined);
  if (p?.status === "published") return { kind: "published", remoteId: p.platformPostId || post._id, url: p.platformPostUrl ?? "", at: p.publishedAt ? new Date(p.publishedAt) : now };
  // A failure the service calls the account's is the account's to mend.
  if (p?.status === "failed" || p?.status === "cancelled" || post.status === "failed" || post.status === "cancelled") return refusedBy(ID, p?.errorMessage, p?.errorCategory === "auth" || p?.errorCategory === "auth_expired" || p?.errorCategory === "authentication", p?.errorCategory);
  return pending(ID, now);
}

async function readPost(key: string, id: string): Promise<ServicePost> {
  const res = await socialRequest({ method: "GET", url: `${API}/posts/${encodeURIComponent(id)}`, headers: authed(key), allow: HOSTS });
  if (res.status !== 200) throw fail(res, false);
  return res.json<{ post: ServicePost }>().post;
}

/** The upload goes to storage, without the key. */
async function upload(key: string, file: { bytes: Uint8Array; mime: string }, i: number): Promise<string> {
  const presign = await socialRequest({ method: "POST", url: `${API}/media/presign`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ filename: pictureName(file.mime, i), contentType: file.mime, size: file.bytes.length }), allow: HOSTS });
  if (presign.status !== 200 && presign.status !== 201) throw fail(presign, false);
  const { uploadUrl, publicUrl } = presign.json<{ uploadUrl: string; publicUrl: string }>();
  const put = await socialRequest({ method: "PUT", url: uploadUrl, headers: { "content-type": file.mime }, body: file.bytes, timeoutMs: 60_000 });
  if (put.status !== 200 && put.status !== 201) throw new SocialError(kindOfStatus(put.status, { wrote: false }), "Zernio's storage did not take the picture.");
  return publicUrl;
}

/** Streamed there without the key. */
async function uploadVideo(key: string, media: VideoBytes, videoId: string): Promise<string> {
  const source = await media.video(videoId);
  const presign = await socialRequest({ method: "POST", url: `${API}/media/presign`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ filename: "video.mp4", contentType: "video/mp4", size: source.size }), allow: HOSTS });
  if (presign.status !== 200 && presign.status !== 201) throw fail(presign, false);
  const { uploadUrl, publicUrl } = presign.json<{ uploadUrl: string; publicUrl: string }>();
  await putVideo(uploadUrl, source);
  return publicUrl;
}

async function uploadDocument(key: string, media: VideoBytes | undefined, documentId: string, name: string): Promise<string> {
  const source = await documentOf(media, documentId);
  const presign = await socialRequest({ method: "POST", url: `${API}/media/presign`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ filename: documentFileName(name), contentType: "application/pdf", size: source.size }), allow: HOSTS });
  if (presign.status !== 200 && presign.status !== 201) throw fail(presign, false);
  const { uploadUrl, publicUrl } = presign.json<{ uploadUrl: string; publicUrl: string }>();
  await putDocument(uploadUrl, source);
  return publicUrl;
}

function specificOf(r: Rendition): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // The first comment rides in the one create call.
  if (r.comment?.text) out.firstComment = r.comment.text;
  if (r.title && (r.network === "youtube" || r.network === "pinterest" || r.network === "reddit")) out.title = r.title;
  if (r.document) out.documentTitle = r.document.title;
  // Nothing sent means everyone.
  if (r.network === "x" && r.replies) out.replySettings = r.replies === "mentioned" ? "mentionedUsers" : r.replies;
  if (r.network === "youtube") out.visibility = r.video?.privacy ?? "public";
  const v = r.video;
  if (v && r.network === "instagram") Object.assign(out, v.way === "story" ? { contentType: "story" } : { shareToFeed: v.inFeed !== false });
  if (v && r.network === "facebook" && v.way !== "post") out.contentType = v.way;
  if (r.network === "pinterest" && r.place) out.boardId = r.place;
  if (r.network === "pinterest" && r.link) out.link = r.link;
  if (r.network === "reddit" && r.place) out.subreddit = r.place.replace(/^r\//, "");
  return out;
}

const videoItem = (r: Rendition, stage: Stage) => ({ url: stage.video!, type: "video", ...(stage.cover ? { thumbnail: stage.cover } : {}), ...(r.video?.alt ? { altText: r.video.alt } : {}) });
const imageItems = (urls: readonly string[], images: Rendition["images"]) => urls.map((url, i) => ({ url, type: "image", altText: images[i]?.alt ?? "" }));

/**
 * Each later item replies to the one before. The top-level `content` is then for display only, so the first part goes
 * in the first item. Zernio answers one result for the whole thread: Growth records the root.
 */
function threadOf(r: Rendition, stage: Stage): Record<string, unknown> {
  if (!r.parts?.length) return {};
  // Where the words already carry it, else at the end of the first part (`contentOf`).
  const url = r.card?.url ?? r.link;
  const first = url && r.parts.some((x) => x.text.includes(url)) ? r.text : contentOf(r);
  const rootMedia = stage.video ? [videoItem(r, stage)] : stage.media?.length ? imageItems(stage.media, r.images) : [];
  const items = [
    { content: first, ...(rootMedia.length ? { mediaItems: rootMedia } : {}) },
    ...r.parts.map((x, i) => ({ content: x.text, ...(stage.partMedia?.[i]?.length ? { mediaItems: imageItems(stage.partMedia[i]!, x.images) } : {}) })),
  ];
  return { threadItems: items };
}

/**
 * A target whose service post is known is read, never sent again; one without is sent with its key, so a repeat
 * within 24 hours is the same post.
 */
async function publish(key: string, a: ServiceTarget, r: Rendition, t: TargetCtx, bytesOf: (id: string) => Promise<{ bytes: Uint8Array; mime: string }>, now: Date = new Date(), videoOf?: VideoBytes): Promise<Outcome> {
  try {
    const stage = { ...t.stage } as Stage;
    if (stage.servicePostId) return outcomeOf(await readPost(key, stage.servicePostId), a.serviceAccountId, now);
    // The level the person chose, or not at all: never a narrower one for them. Asked before any upload, and only before
    // the line's first send, decided by its own record (`sent`), never by a clock: on a later attempt a refusal would
    // turn a post that may have landed into Did not go.
    const level = r.privacy ?? "PUBLIC_TO_EVERYONE";
    if (a.network === "tiktok" && !stage.sent) {
      const info = await socialRequest({ method: "GET", url: `${API}/accounts/${encodeURIComponent(a.serviceAccountId)}/tiktok/creator-info?mediaType=${r.images.length ? "photo" : "video"}`, headers: authed(key), allow: HOSTS });
      if (info.status !== 200) {
        const err = fail(info, false);
        return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
      }
      const creator = info.json<{ creator?: { maxVideoPostDurationSec?: number }; privacyLevels?: Array<{ value: string; label?: string }> }>();
      const levels = creator.privacyLevels ?? [];
      if (!levels.some((l) => l.value === level))
        return { kind: "refused", detail: `This TikTok account does not allow posts ${level === "PUBLIC_TO_EVERYONE" ? "open to everyone" : "seen by whom this post chose"} (TikTok offers it: ${levels.map((l) => l.label ?? l.value).join(", ") || "nothing"}). Change it in TikTok, or post this one by hand.` };
      // The creator's own longest video, often shorter than the limits table's 600 seconds. Its name is unconfirmed until a
      // live key; absent, the table's limit holds.
      const most = creator.creator?.maxVideoPostDurationSec;
      if (r.video && typeof most === "number" && most > 0 && r.video.durationMs > most * 1000)
        return { kind: "refused", detail: `This TikTok account takes videos up to ${most} seconds, and this one runs ${Math.ceil(r.video.durationMs / 1000)}. Trim it, or post this one by hand.` };
    }
    if (r.images.length && !stage.media) {
      const urls = [];
      for (const [i, img] of r.images.entries()) urls.push(await upload(key, await bytesOf(img.imageId), i));
      stage.media = urls;
      await t.saveStage(stage);
    }
    // Uploaded once, its address kept in the stage, so a retry never uploads it again.
    if (r.video && !stage.video) {
      const media = videoSourceOf(videoOf);
      const takesCover = (a.network === "facebook" && r.video.way !== "story") || a.network === "youtube" || a.network === "linkedin";
      if (takesCover && r.video.coverImageId && stage.cover === undefined) {
        stage.cover = await upload(key, await media.cover(r.video.coverImageId), 0);
        await t.saveStage(stage);
      }
      stage.video = await uploadVideo(key, media, r.video.videoId);
      await t.saveStage(stage);
    }
    // Each part's in its own list, uploaded once.
    if (r.parts?.some((x) => x.images.length) && !stage.partMedia) {
      const lists: string[][] = [];
      for (const part of r.parts) {
        const urls = [];
        for (const [i, img] of part.images.entries()) urls.push(await upload(key, await bytesOf(img.imageId), i));
        lists.push(urls);
      }
      stage.partMedia = lists;
      await t.saveStage(stage);
    }
    if (r.document && !stage.document) {
      stage.document = await uploadDocument(key, videoOf, r.document.documentId, r.document.name);
      await t.saveStage(stage);
    }
    if (a.network === "tiktok" && !stage.sent) {
      stage.sent = true;
      await t.saveStage(stage);
    }
    const specific = { ...specificOf(r), ...threadOf(r, stage) };
    const threaded = !!r.parts?.length;
    const body = {
      content: r.video?.way === "story" ? "" : contentOf(r),
      platforms: [{ platform: platformOf(a.network), accountId: a.serviceAccountId, ...(Object.keys(specific).length ? { platformSpecificData: specific } : {}) }],
      ...(stage.video && !threaded ? { mediaItems: [videoItem(r, stage)] } : {}),
      ...(stage.document && r.document ? { mediaItems: [{ url: stage.document, type: "document", title: r.document.title }] } : {}),
      ...(stage.media?.length && !threaded ? { mediaItems: imageItems(stage.media, r.images) } : {}),
      // TikTok asks that the person saw the post and agreed to it: a person released it in Growth.
      ...(a.network === "tiktok" ? { tiktokSettings: { privacy_level: level, content_preview_confirmed: true, express_consent_given: true } } : {}),
      publishNow: true,
    };
    const res = await socialRequest({ method: "POST", url: `${API}/posts`, headers: authed(key, { ...JSON_HEADERS, "idempotency-key": t.key }), body: JSON.stringify(body), allow: HOSTS, timeoutMs: 60_000 });
    // 201 made it, 200 is the post an earlier send with this key made, 207 made it but did not publish everywhere.
    if (res.status === 200 || res.status === 201 || res.status === 207) {
      const post = res.json<{ post: ServicePost }>().post;
      await t.saveStage({ ...stage, servicePostId: post._id });
      return outcomeOf(post, a.serviceAccountId, now);
    }
    const err = fail(res, true);
    return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
  } catch (err) {
    return outcomeOfError(err);
  }
}

/**
 * With the service's post id: published is found; anything else is absent, and the next attempt reads that post
 * rather than send. Without it, absent within 24 hours (the same key is the same post); past them, nothing can tell.
 */
async function find(key: string, a: ServiceTarget, t: Pick<TargetCtx, "stage" | "firstAttemptAt">, now: Date = new Date()): Promise<Found> {
  const id = (t.stage as Stage).servicePostId;
  if (!id) return unseenFound(t, now);
  try {
    const out = outcomeOf(await readPost(key, id), a.serviceAccountId, now);
    return out.kind === "published" ? { found: { remoteId: out.remoteId, url: out.url, at: out.at } } : "absent";
  } catch {
    return "cannot_tell";
  }
}

async function figures(key: string, a: ServiceTarget, reads: readonly FigureRead[]): Promise<FiguresRead> {
  const out: FiguresRead = new Map();
  const shown = NETWORKS[a.network].limits.figures;
  for (const { remoteId: id } of reads) {
    const res = await socialRequest({ method: "GET", url: `${API}/analytics?postId=${encodeURIComponent(id)}`, headers: authed(key), allow: HOSTS });
    // Not yet published everywhere, or still syncing.
    if (res.status === 202) continue;
    // A plan without figures: said once, and the reads stop. Never the account's fault.
    if (res.status === 402) throw new SocialError("forbidden", NO_FIGURES_ON_PLAN);
    // The service no longer has this post.
    if (res.status === 404 || res.status === 424) {
      out.set(id, null);
      continue;
    }
    if (res.status !== 200) throw fail(res, false);
    const b = res.json<{ analytics?: Record<string, unknown>; platformAnalytics?: Array<{ platformPostId?: string; analytics?: Record<string, unknown> }> }>();
    out.set(id, figuresOf(a.network, b.platformAnalytics?.find((p) => p.platformPostId === id)?.analytics ?? b.analytics ?? {}, shown));
  }
  return out;
}

/**
 * One value a day, taken at 02:00 UTC, so the last two days are asked. 402 is a plan without analytics; 403 a key
 * whose analytics group is off.
 */
async function audience(key: string, a: ServiceTarget, now: Date = new Date()): Promise<Audience> {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const q = new URLSearchParams({ accountId: a.serviceAccountId, metrics: "followers", granularity: "day", fromDate: day(now.getTime() - 86_400_000), toDate: day(now.getTime()) });
  const res = await socialRequest({ method: "GET", url: `${API}/metrics/accounts?${q.toString()}`, headers: authed(key), allow: HOSTS });
  if (res.status === 402 || res.status === 403) throw new SocialError("forbidden", NO_AUDIENCE_ON_PLAN);
  if (res.status !== 200) throw fail(res, false);
  const rows = res.json<{ data?: Array<{ date?: string; accountId?: string | null; metrics?: Record<string, unknown> }> }>().data ?? [];
  const mine = rows.filter((r) => r.accountId === a.serviceAccountId && counted(r.metrics?.followers) !== null).sort((x, y) => String(y.date).localeCompare(String(x.date)));
  return { followers: counted(mine[0]?.metrics?.followers) };
}

/** Its `externalId` is the person's key. */
async function personProfile(key: string, person: PersonPlace): Promise<string | { error: string }> {
  const mine = async () => {
    const found = await socialRequest({ method: "GET", url: `${API}/profiles?externalId=${encodeURIComponent(person.key)}`, headers: authed(key), allow: HOSTS });
    if (found.status !== 200) throw fail(found, false);
    return found.json<{ profiles?: Array<{ _id: string; externalId?: string | null }> }>().profiles?.find((p) => p.externalId === person.key)?._id ?? null;
  };
  const had = await mine();
  if (had) return had;
  // Named by the person's key, never their name: Zernio's names are unique, and a name another profile holds answers
  // 409 with that other profile's id.
  const made = await socialRequest({ method: "POST", url: `${API}/profiles`, headers: authed(key, { ...JSON_HEADERS, "idempotency-key": `growth-profile-${person.key}` }), body: JSON.stringify({ name: person.key, externalId: person.key }), allow: HOSTS });
  if (made.status === 409) {
    // Taken only when it is this person's own, looked up again by its key.
    return (await mine()) ?? { error: `Zernio already has a profile named ${person.key} that is not this person's: rename or remove it in Zernio, then connect again.` };
  }
  if (made.status !== 200 && made.status !== 201) throw fail(made, true);
  return made.json<{ profile: { _id: string } }>().profile._id;
}

/** Its default one (listed first), never one Growth made for a person. */
async function companyProfile(key: string): Promise<string | null> {
  const all = (await allProfiles(key)).filter((p) => !isPersonKey(p.externalId));
  return (all.find((p) => p.isDefault) ?? all[0])?._id ?? null;
}

/** The company's default one, or the person's own. */
async function connectLink(key: string, opts: { person: PersonPlace | null; network: NetworkId | null; back: string }): Promise<ConnectLink> {
  if (!opts.network) return { error: "Choose the network to connect first." };
  const profileId = opts.person ? await personProfile(key, opts.person) : await companyProfile(key);
  if (!profileId) return { error: "Zernio has no profile to connect it into yet: make one in Zernio first." };
  if (typeof profileId === "object") return profileId;
  const q = new URLSearchParams({ profileId, redirect_url: opts.back });
  const res = await socialRequest({ method: "GET", url: `${API}/connect/${platformOf(opts.network)}?${q.toString()}`, headers: authed(key), allow: HOSTS });
  if (res.status !== 200) throw fail(res, false);
  const url = res.json<{ authUrl?: string }>().authUrl;
  return url ? { url } : { error: "Zernio did not give a page to connect it on." };
}

/**
 * Zernio refuses (400) while an account is still connected in it and documents no call that disconnects one, so then
 * a manager does it by hand.
 */
async function removePerson(key: string, person: PersonPlace): Promise<"removed" | "none" | { byHand: string }> {
  const found = await socialRequest({ method: "GET", url: `${API}/profiles?externalId=${encodeURIComponent(person.key)}`, headers: authed(key), allow: HOSTS });
  if (found.status !== 200) throw fail(found, false);
  const id = found.json<{ profiles?: ProfileRow[] }>().profiles?.find((p) => p.externalId === person.key)?._id;
  if (!id) return "none";
  const res = await socialRequest({ method: "DELETE", url: `${API}/profiles/${encodeURIComponent(id)}`, headers: authed(key), allow: HOSTS });
  if (res.status === 200 || res.status === 204) return "removed";
  if (res.status === 400) return { byHand: `Zernio keeps ${person.name}'s own profile (${person.key}) while an account is connected in it: disconnect its accounts in Zernio, then delete the profile there.` };
  throw fail(res, false);
}

export const zernio: ServiceRoute = { id: ID, hosts: HOSTS, checkKey, listAccounts, getAccount, publish, find, figures, audience, connectLink, connectsOneNetwork: true, removePerson };
