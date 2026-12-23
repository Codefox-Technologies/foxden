import { NO_FIGURES_ON_PLAN, redact, SocialError } from "../errors";
import { JSON_HEADERS, socialRequest, type StreamBody } from "../http";
import { NETWORKS } from "../networks";
import { counted, type Audience, type Found, type FiguresRead, type NetworkId, type Outcome, type Rendition, type RenditionVideo, type TargetCtx, type VideoBytes } from "../networks/types";
import { isPersonKey, networksOf } from "../services";
import { contentOf, failure, figuresOf, KEY_KEEP_MS, multipart, multipartStream, NO_AUDIENCE_ON_PLAN, outcomeOfError, pending, pictureName, refusedBy, said, videoSourceOf, documentOf, documentFileName, type ConnectLink, type FigureRead, type PersonPlace, type ServiceAccount, type ServiceRoute, type ServiceTarget } from "./service-kit";

/**
 * Every shape is the documented one, unconfirmed until a live run. Every send carries `Idempotency-Key: <target key>`
 * (kept 24 hours, a repeat answered with the first job whatever the body) and `request_id: <target key>`, so a lost
 * answer is asked about by Growth's own id. Every send is `async_upload`: the answer is the request's id, and the
 * result is read after.
 */
export const API = "https://api.upload-post.com";
const HOSTS = ["https://api.upload-post.com"] as const;
const ID = "upload_post" as const;
const authed = (key: string, more: Record<string, string> = {}) => ({ authorization: `Apikey ${key}`, ...more });
const WAIT = ["IDEMPOTENCY_KEY_IN_USE"] as const;
const RECONNECT = ["facebook_reconnect_required", "facebook_reauth_required", "linkedin_reauth_required", "threads_reconnect_required", "account_reauth_required"] as const;
const fail = (res: Parameters<typeof failure>[1], wrote: boolean) => failure(ID, res, wrote, { wait: WAIT, reconnect: RECONNECT });

async function checkKey(key: string): Promise<{ works: boolean; detail: string | null }> {
  const res = await socialRequest({ method: "GET", url: `${API}/api/uploadposts/me`, headers: authed(key), allow: HOSTS });
  if (res.status === 200) return { works: true, detail: null };
  if (res.status >= 500) throw new SocialError("transient", "Upload-Post did not answer.");
  return { works: false, detail: fail(res, false).detail || "Upload-Post did not accept this key." };
}

type Connected = { username?: string; handle?: string; display_name?: string; reauth_required?: boolean } | string | null;
interface Profile {
  username: string;
  display_name?: string | null;
  social_accounts?: Record<string, Connected>;
}
interface Page {
  id: string;
  name?: string;
  vanityName?: string | null;
}

const REACHED = () => networksOf(ID);
const PAGES: readonly NetworkId[] = ["google_business", "telegram", "discord", "slack"];

function accountOf(profile: Profile, network: NetworkId, c: Exclude<Connected, string | null>, page?: Page): ServiceAccount {
  const handle = c.handle ? (network === "instagram" || network === "x" || network === "tiktok" || network === "threads" ? `@${c.handle.replace(/^@/, "")}` : c.handle) : null;
  return {
    serviceId: page ? `${profile.username}/${network}/${page.id}` : `${profile.username}/${network}`,
    network,
    kind: page && page.id !== "personal" ? "page" : PAGES.includes(network) ? "page" : "profile",
    name: page?.name || c.display_name || handle || c.username || network,
    url: network === "linkedin" && page?.vanityName ? `https://www.linkedin.com/company/${page.vanityName}/` : null,
    needsReconnecting: Boolean(c.reauth_required),
    platformUserId: page && page.id !== "personal" ? page.id : (c.username ?? null),
    person: isPersonKey(profile.username) ? profile.username : null,
    config: { profile: profile.username, ...(page ? { pageId: page.id } : {}) },
  };
}

/**
 * Upload-Post's own docs disagree on Facebook's names: `{id, name}` in /api/get-facebook-pages.md, `page_id` and
 * `page_name` in /api/user-profiles.md.
 */
async function pagesOf(key: string, kind: "facebook" | "linkedin", profile: string): Promise<Page[]> {
  const res = await socialRequest({ method: "GET", url: `${API}/api/uploadposts/${kind}/pages?profile=${encodeURIComponent(profile)}`, headers: authed(key), allow: HOSTS });
  // No Page to list is an answer, not a failure.
  if (res.status === 404) return [];
  if (res.status !== 200) throw fail(res, false);
  return res.json<{ pages?: Page[] }>().pages ?? [];
}

async function listAccounts(key: string): Promise<ServiceAccount[]> {
  const res = await socialRequest({ method: "GET", url: `${API}/api/uploadposts/users`, headers: authed(key), allow: HOSTS });
  if (res.status !== 200) throw fail(res, false);
  const out: ServiceAccount[] = [];
  for (const profile of res.json<{ profiles?: Profile[] }>().profiles ?? []) {
    for (const network of REACHED()) {
      const c = profile.social_accounts?.[network];
      // The network is on the profile but not connected yet.
      if (!c || typeof c !== "object") continue;
      if (network === "facebook") for (const page of await pagesOf(key, "facebook", profile.username)) out.push(accountOf(profile, network, c, page));
      else if (network === "linkedin") {
        out.push(accountOf(profile, network, c, { id: "personal", name: c.display_name ?? c.handle ?? undefined }));
        for (const page of await pagesOf(key, "linkedin", profile.username)) out.push(accountOf(profile, network, c, page));
      } else out.push(accountOf(profile, network, c));
    }
  }
  return out;
}

const profileOf = (a: Pick<ServiceTarget, "config" | "serviceAccountId">): string => String(a.config.profile ?? a.serviceAccountId.split("/")[0]);

async function getAccount(key: string, a: ServiceTarget): Promise<ServiceAccount> {
  const res = await socialRequest({ method: "GET", url: `${API}/api/uploadposts/users/${encodeURIComponent(profileOf(a))}`, headers: authed(key), allow: HOSTS });
  if (res.status === 404) throw new SocialError("not_found", "Upload-Post no longer has this profile.");
  if (res.status !== 200) throw fail(res, false);
  const b = res.json<{ profile?: Profile } & Profile>();
  const profile = b.profile ?? b;
  const c = profile.social_accounts?.[a.network];
  if (!c || typeof c !== "object") throw new SocialError("not_found", `Upload-Post no longer has this profile's ${NETWORKS[a.network].label} account.`);
  if (c.reauth_required) throw new SocialError("auth", `Upload-Post says this ${NETWORKS[a.network].label} account needs reconnecting there.`);
  const pageId = typeof a.config.pageId === "string" ? a.config.pageId : null;
  return accountOf(profile, a.network, c, pageId ? { id: pageId, name: a.handle } : undefined);
}

/** `documentSent`: a PDF's one POST was made, so "no record of it" is never read as "send it again". */
type Stage = { requestId?: string; documentSent?: true };

interface HistoryRow {
  platform?: string;
  success?: boolean;
  platform_post_id?: string | string[] | null;
  post_url?: string | null;
  error_message?: string | null;
  upload_timestamp?: string;
  fallback_to_inbox?: boolean;
}

type Status = { status?: string; message?: string; results?: Array<{ platform?: string; success?: boolean; message?: string; status?: string; error_code?: string }> };

async function statusOf(key: string, requestId: string): Promise<Status | "not_found"> {
  const res = await socialRequest({ method: "GET", url: `${API}/api/uploadposts/status?request_id=${encodeURIComponent(requestId)}`, headers: authed(key), allow: HOSTS });
  if (res.status === 404) return "not_found";
  if (res.status !== 200) throw fail(res, false);
  return res.json<Status>();
}

/** "not found" is never sent. */
async function readRequest(key: string, a: ServiceTarget, requestId: string, now: Date): Promise<Outcome | "not_found"> {
  const hist = await socialRequest({ method: "GET", url: `${API}/api/uploadposts/history?request_id=${encodeURIComponent(requestId)}&limit=10`, headers: authed(key), allow: HOSTS });
  if (hist.status !== 200) throw fail(hist, false);
  const row = (hist.json<{ history?: HistoryRow[] }>().history ?? []).find((h) => h.platform === a.network);
  if (row) {
    // TikTok's daily limit on new posting apps reached: the post waits as a draft in the account's inbox. Publish again
    // would make a second one, so not known.
    if (row.success && row.fallback_to_inbox) return { kind: "refused", notKnown: true, detail: "TikTok put it in the account's inbox as a draft instead of posting it (TikTok's daily limit). Open TikTok to publish it there, then say it is there." };
    if (row.success) {
      const id = Array.isArray(row.platform_post_id) ? row.platform_post_id[0] : row.platform_post_id;
      const url = row.post_url?.startsWith("http") ? row.post_url : "";
      return { kind: "published", remoteId: String(id ?? requestId), url, at: row.upload_timestamp ? new Date(row.upload_timestamp) : now };
    }
    // A failed row while Upload-Post retries it by itself (`retryable`) is still going.
    const now_ = await statusOf(key, requestId);
    if (now_ !== "not_found" && now_.results?.find((x) => x.platform === a.network)?.status === "retryable") return pending(ID, now);
    return refusedBy(ID, row.error_message);
  }
  const s = await statusOf(key, requestId);
  if (s === "not_found") return "not_found";
  const mine = s.results?.find((x) => x.platform === a.network);
  if (s.status === "failed") return refusedBy(ID, s.message);
  if (mine && (mine.status === "failed" || (mine.success === false && mine.status !== "retryable"))) return refusedBy(ID, mine.message, false, mine.error_code);
  return pending(ID, now);
}

/** Beside the default `title`, on picture and video uploads. */
const DESCRIBED: readonly NetworkId[] = ["linkedin", "facebook", "instagram", "pinterest", "youtube", "reddit", "tiktok"];
const TITLED: readonly NetworkId[] = ["youtube", "reddit", "pinterest"];
/** Pinterest's is one string, Discord's joined by bars. */
const ALT_LIST: readonly NetworkId[] = ["linkedin", "facebook", "x", "instagram", "threads"];

export function formOf(a: ServiceTarget, r: Rendition, key: string, postId: string): { endpoint: string; fields: Array<[string, string]> } {
  const n = a.network;
  const caption = contentOf(r);
  const pictures = r.images.length > 0;
  const fields: Array<[string, string]> = [["user", profileOf(a)], ["platform[]", n], ["request_id", key], ["async_upload", "true"], ["external_id", postId]];
  // LinkedIn alone: its title is the document's, the words its description.
  if (r.document) {
    const page = typeof a.config.pageId === "string" ? a.config.pageId : null;
    return { endpoint: "/api/upload_document", fields: [...fields, ["title", r.document.title], ["description", caption], ["visibility", "PUBLIC"], ["target_linkedin_page_id", page ?? "personal"], ...(r.comment?.text ? ([["first_comment", r.comment.text]] as Array<[string, string]>) : [])] };
  }
  // Nothing sent means everyone.
  if (n === "x" && r.replies) fields.push(["reply_settings", r.replies === "mentioned" ? "mentionedUsers" : r.replies]);
  if (r.video) return { endpoint: "/api/upload", fields: [...fields, ...videoFields(a, r, r.video, caption)] };
  if (!pictures) {
    fields.push(["title", TITLED.includes(n) ? (r.title ?? "") : caption]);
    if (n === "reddit") fields.push(["description", caption]);
  } else if (n === "tiktok") {
    // Only when the post has one, never its words: they are the description, all TikTok shows without a title.
    if (r.title) fields.push(["title", r.title]);
    fields.push(["tiktok_description", caption]);
    // Omitted, Upload-Post would send it to everyone.
    if (r.privacy) fields.push(["privacy_level", r.privacy]);
  } else {
    fields.push(["title", TITLED.includes(n) ? (r.title ?? "") : caption]);
    if (DESCRIBED.includes(n)) fields.push(["description", caption]);
  }
  const page = typeof a.config.pageId === "string" ? a.config.pageId : null;
  if (n === "facebook" && page) fields.push(["facebook_page_id", page]);
  if (n === "linkedin") fields.push(["target_linkedin_page_id", page ?? "personal"]);
  if (n === "pinterest") {
    if (r.place) fields.push(["pinterest_board_id", r.place]);
    if (r.title) fields.push(["pinterest_title", r.title]);
    if (r.link) fields.push(["pinterest_link", r.link]);
  }
  if (n === "reddit" && r.place) fields.push(["subreddit", r.place.replace(/^r\//, "")]);
  if (r.comment?.text) fields.push(["first_comment", r.comment.text]);
  if (pictures) {
    const alts = r.images.map((i) => i.alt);
    if (ALT_LIST.includes(n)) fields.push([`${n}_alt_text`, JSON.stringify(alts)]);
    else if (n === "pinterest") fields.push(["pinterest_alt_text", alts[0] ?? ""]);
    else if (n === "discord") fields.push(["discord_alt_text", alts.join("|")]);
  }
  return { endpoint: pictures ? "/api/upload_photos" : "/api/upload_text", fields };
}

export function videoFields(a: ServiceTarget, r: Rendition, v: RenditionVideo, caption: string): Array<[string, string]> {
  const n = a.network;
  const story = v.way === "story";
  const fields: Array<[string, string]> = [["title", TITLED.includes(n) ? (r.title ?? "") : story ? "" : caption]];
  if (DESCRIBED.includes(n) && !story) fields.push(["description", caption]);
  const page = typeof a.config.pageId === "string" ? a.config.pageId : null;
  if (n === "facebook" && page) fields.push(["facebook_page_id", page]);
  if (n === "linkedin") fields.push(["target_linkedin_page_id", page ?? "personal"]);
  if (n === "instagram") {
    fields.push(["media_type", story ? "STORIES" : "REELS"]);
    if (!story) fields.push(["share_to_feed", String(v.inFeed !== false)]);
    if (v.coverAtMs !== null) fields.push(["thumb_offset", String(v.coverAtMs)]);
  }
  if (n === "facebook") fields.push(["facebook_media_type", v.way === "reel" ? "REELS" : story ? "STORIES" : "VIDEO"]);
  if (n === "youtube") fields.push(["privacyStatus", v.privacy ?? "public"]);
  if (n === "tiktok") {
    if (r.privacy) fields.push(["privacy_level", r.privacy]);
    if (v.coverAtMs !== null) fields.push(["cover_timestamp", String(v.coverAtMs)]);
  }
  if (n === "pinterest") {
    if (r.place) fields.push(["pinterest_board_id", r.place]);
    if (r.title) fields.push(["pinterest_title", r.title]);
    if (r.link) fields.push(["pinterest_link", r.link]);
    if (v.coverAtMs !== null) fields.push(["pinterest_cover_image_key_frame_time", String(Math.round(v.coverAtMs / 1000))]);
  }
  if (v.alt && (n === "x" || n === "threads" || n === "pinterest" || n === "discord")) fields.push([`${n}_alt_text`, v.alt]);
  if (r.comment?.text) fields.push(["first_comment", r.comment.text]);
  return fields;
}

/** By its field. */
const coverField = (n: NetworkId, way: RenditionVideo["way"]): string | null =>
  n === "instagram" && way !== "story" ? "cover_image" : n === "facebook" && way !== "story" ? "facebook_thumbnail" : n === "linkedin" || n === "youtube" || n === "x" ? "thumbnail" : null;

async function publish(key: string, a: ServiceTarget, r: Rendition, t: TargetCtx, bytesOf: (id: string) => Promise<{ bytes: Uint8Array; mime: string }>, now: Date = new Date(), videoOf?: VideoBytes): Promise<Outcome> {
  try {
    const stage = { ...t.stage } as Stage;
    if (stage.requestId) {
      const read = await readRequest(key, a, stage.requestId, now);
      // No record of it: it never arrived, so it is sent again below, under the same key.
      if (read !== "not_found") return read;
    }
    // The document page does not say it keeps the retry key, so a PDF once POSTed is never POSTed again blind.
    if (stage.documentSent) return { kind: "refused", notKnown: true, detail: "Upload-Post has no record of this PDF's send, and may not keep a retry key for documents. Look at the account: if it is there, say so." };
    const { endpoint, fields } = formOf(a, r, t.key, t.postId);
    const files = [];
    for (const [i, img] of r.images.entries()) {
      const file = await bytesOf(img.imageId);
      files.push({ name: "photos[]", filename: pictureName(file.mime, i), mime: file.mime, bytes: file.bytes });
    }
    // Streamed out of the store after the fields.
    let form: { body: Uint8Array | StreamBody; contentType: string };
    if (r.video) {
      const media = videoSourceOf(videoOf);
      const field = r.video.coverImageId ? coverField(a.network, r.video.way) : null;
      if (field) {
        const cover = await media.cover(r.video.coverImageId!);
        files.push({ name: field, filename: "cover.jpg", mime: cover.mime, bytes: cover.bytes });
      }
      form = multipartStream(fields, files, { name: "video", filename: "video.mp4", source: await media.video(r.video.videoId) });
    } else if (r.document) {
      const source = await documentOf(videoOf, r.document.documentId);
      form = multipartStream(fields, files, { name: "document", filename: documentFileName(r.document.name), mime: "application/pdf", source });
      stage.documentSent = true;
      stage.requestId = t.key;
      await t.saveStage(stage);
    } else form = multipart(fields, files);
    const res = await socialRequest({ method: "POST", url: `${API}${endpoint}`, headers: authed(key, { "content-type": form.contentType, "idempotency-key": t.key }), body: form.body, allow: HOSTS, timeoutMs: r.video || r.document ? 25 * 60_000 : 60_000 });
    if (res.status === 200 || res.status === 201 || res.status === 202) {
      const b = res.json<{ request_id?: string; results?: Record<string, { success?: boolean; url?: string; post_id?: string; platform_post_id?: string; error?: string; error_code?: string; skipped?: boolean; skip_reason?: string }> }>();
      await t.saveStage({ ...stage, requestId: b.request_id ?? t.key });
      const mine = b.results?.[a.network];
      // An answer that came back whole.
      if (mine?.skipped) return { kind: "not_found", detail: "Upload-Post says this profile has no account connected for it any more." };
      if (mine?.success === false) return refusedBy(ID, mine.error, false, mine.error_code);
      if (mine?.success) return { kind: "published", remoteId: String(mine.platform_post_id ?? mine.post_id ?? b.request_id ?? t.key), url: mine.url?.startsWith("http") ? mine.url : "", at: now };
      return pending(ID, now);
    }
    // Answered and not taken (a 4xx): a later attempt may send it.
    if (res.status >= 400 && res.status < 500 && stage.documentSent) await t.saveStage({ requestId: stage.requestId });
    // Reddit is closed at Upload-Post, never a retry. Only that code is final: any other 503 may have reached it, so it
    // is in doubt and asked about by its id.
    const err = fail(res, true);
    if (res.status === 503 && said(res).code === "reddit_unavailable") return { kind: "refused", detail: `Upload-Post says: ${err.detail}` };
    return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
  } catch (err) {
    return outcomeOfError(err);
  }
}

/**
 * The target's key is its `request_id`. Never recorded is absent; anything still going is absent within the key's day
 * (a send under the same key is the same job), past it nothing can tell.
 */
async function find(key: string, a: ServiceTarget, t: Pick<TargetCtx, "stage" | "firstAttemptAt" | "key">, now: Date = new Date()): Promise<Found> {
  try {
    const read = await readRequest(key, a, (t.stage as Stage).requestId ?? t.key, now);
    if (read === "not_found") return (t.stage as Stage).documentSent ? "cannot_tell" : "absent";
    if (read.kind === "published") return { found: { remoteId: read.remoteId, url: read.url, at: read.at } };
    return now.getTime() - t.firstAttemptAt.getTime() < KEY_KEEP_MS - 3_600_000 ? "absent" : "cannot_tell";
  } catch {
    return "cannot_tell";
  }
}

/** 100 reads in 5 minutes at most. */
async function figures(key: string, a: ServiceTarget, reads: readonly FigureRead[]): Promise<FiguresRead> {
  const out: FiguresRead = new Map();
  const shown = NETWORKS[a.network].limits.figures;
  if (!shown.length) return out;
  for (const { remoteId } of reads) {
    const q = new URLSearchParams({ platform_post_id: remoteId, platform: a.network, user: profileOf(a) });
    const res = await socialRequest({ method: "GET", url: `${API}/api/uploadposts/post-analytics?${q.toString()}`, headers: authed(key), allow: HOSTS });
    // A 404 is the account's profile not found at Upload-Post, never the post gone.
    if (res.status === 404) throw new SocialError("auth", "Upload-Post does not know this account's profile: its check says whether to reconnect it.");
    if (res.status === 403) {
      // X's post_not_owned is this one post's: no figures for it, the others read on.
      if (said(res).code === "post_not_owned") continue;
      throw new SocialError("forbidden", NO_FIGURES_ON_PLAN);
    }
    if (res.status !== 200) throw fail(res, false);
    const p = res.json<{ platforms?: Record<string, { post_metrics?: Record<string, unknown>; post_metrics_error?: string }> }>().platforms?.[a.network];
    if (p?.post_metrics) out.set(remoteId, figuresOf(a.network, p.post_metrics, shown));
  }
  return out;
}

export const PAGES_ONLY_AUDIENCE = "Upload-Post gives followers for a Facebook Page or a LinkedIn company page, not a personal profile.";

/**
 * LinkedIn answers for company pages only. A network's own failure comes back inside its key while the call answers
 * 200.
 */
async function audience(key: string, a: ServiceTarget): Promise<Audience> {
  const q = new URLSearchParams({ platforms: a.network });
  const page = typeof a.config.pageId === "string" && a.config.pageId !== "personal" ? a.config.pageId : null;
  if (a.network === "facebook") {
    if (!page) return { followers: null };
    q.set("page_id", page);
  }
  if (a.network === "linkedin") {
    if (!page) return { followers: null };
    q.set("page_urn", page);
  }
  const res = await socialRequest({ method: "GET", url: `${API}/api/analytics/${encodeURIComponent(profileOf(a))}?${q.toString()}`, headers: authed(key), allow: HOSTS });
  if (res.status === 402 || res.status === 403) throw new SocialError("forbidden", NO_AUDIENCE_ON_PLAN);
  if (res.status === 404) throw new SocialError("auth", "Upload-Post does not know this account's profile: its check says whether to reconnect it.");
  if (res.status !== 200) throw fail(res, false);
  const mine = res.json<Record<string, unknown>>()[a.network];
  const block = mine && typeof mine === "object" ? (mine as Record<string, unknown>) : null;
  const followers = counted(block?.followers);
  if (followers === null) {
    const said = typeof mine === "string" ? mine : typeof block?.message === "string" ? block.message : typeof block?.error === "string" ? block.error : null;
    if (said) throw new SocialError("transient", `Upload-Post says: ${redact(said)}`);
    return { followers: null };
  }
  return { followers, following: counted(block?.following), posts: counted(block?.posts_count) };
}

/** A 409 says it is there already. */
async function personProfile(key: string, person: PersonPlace): Promise<{ error: string } | null> {
  const res = await socialRequest({ method: "POST", url: `${API}/api/uploadposts/users`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ username: person.key, display_name: person.name.slice(0, 100) }), allow: HOSTS });
  if (res.status === 201 || res.status === 200 || res.status === 409) return null;
  if (res.status === 403) return { error: "Upload-Post's plan has no room for another profile (Basic has 5, the company's included). Add room at Upload-Post, then try again." };
  throw fail(res, true);
}

/** A person's own go on a connect page for their own profile, a link valid 48 hours. */
async function connectLink(key: string, opts: { person: PersonPlace | null; network: NetworkId | null; back: string }): Promise<ConnectLink> {
  if (!opts.person) return { url: "https://app.upload-post.com/manage-users" };
  const made = await personProfile(key, opts.person);
  if (made) return made;
  const res = await socialRequest({ method: "POST", url: `${API}/api/uploadposts/users/generate-jwt`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ username: opts.person.key, redirect_url: opts.back }), allow: HOSTS });
  // 403 PROFILE_BLOCKED, 404 PROFILE_NOT_FOUND.
  const why = said(res);
  if (res.status === 403) return { error: why.code === "PROFILE_BLOCKED" || !why.code ? `Upload-Post says your own profile there is blocked${why.message ? ` ("${why.message}")` : ""}: a person who can manage the company's Upload-Post can look at it there, or connect your account under your profile.` : `Upload-Post refused to open its connect page (${why.code}): a person who can manage the company's Upload-Post can connect your account there, under your profile.` };
  if (res.status === 404) return { error: "Upload-Post says your own profile is not there any more: try again, and it is made anew." };
  if (res.status !== 200) throw fail(res, true);
  const url = res.json<{ access_url?: string }>().access_url;
  return url ? { url } : { error: "Upload-Post did not give a page to connect on." };
}

async function boards(key: string, a: ServiceTarget): Promise<Array<{ id: string; name: string }>> {
  const res = await socialRequest({ method: "GET", url: `${API}/api/uploadposts/pinterest/boards?user=${encodeURIComponent(profileOf(a))}`, headers: authed(key), allow: HOSTS });
  if (res.status === 404) return [];
  if (res.status !== 200) throw fail(res, false);
  return (res.json<{ boards?: Array<{ id: string; name?: string }> }>().boards ?? []).map((b) => ({ id: String(b.id), name: b.name ?? String(b.id) }));
}

/** 404: none. */
async function removePerson(key: string, person: PersonPlace): Promise<"removed" | "none"> {
  const res = await socialRequest({ method: "DELETE", url: `${API}/api/uploadposts/users`, headers: authed(key, JSON_HEADERS), body: JSON.stringify({ username: person.key }), allow: HOSTS });
  if (res.status === 200) return "removed";
  if (res.status === 404) return "none";
  throw fail(res, false);
}

export const uploadPost: ServiceRoute = { id: ID, hosts: HOSTS, checkKey, listAccounts, getAccount, publish, find, figures, audience, connectLink, connectsOneNetwork: false, boards, removePerson };
