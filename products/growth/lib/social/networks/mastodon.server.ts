import { kindOfStatus, redact, SocialError } from "../errors";
import { JSON_HEADERS, socialRequest, type SocialResponse } from "../http";
import { multipartStream } from "../routes/service-kit";
import type { CredentialCtx, BytesOf, HandleChoice } from "./bluesky.server";
import { counted, type Audience, type AccountLimits, type CommentCtx, type Figures, type FiguresRead, type Found, type Identity, type Outcome, type Rendition, type TargetCtx, type VideoBytes } from "./types";

/**
 * Every server is a host a person named, so every call goes through the guard. Tokens do not expire: an account
 * breaks only when its token is refused or its server stops answering. The target's key is the status's
 * `Idempotency-Key`, which the server keeps for up to an hour: a retry within 55 minutes gets the one status back;
 * later, Growth cannot tell.
 */

export interface MastodonCredentials {
  /** None kept for a pasted token. */
  scopes?: string[];
  token: string;
}

export interface MastodonServer {
  host: string;
  version: string;
  limits: AccountLimits;
}

/** As a person types it. */
export function hostOf(raw: string): string | null {
  const text = raw.trim().replace(/^@?[^@\s]+@(?=[^@\s]+$)/, "");
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.pathname.replace(/\/+$/, "") !== "") return null;
    return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ? url.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

async function failure(res: SocialResponse, wrote: boolean): Promise<SocialError> {
  let said = "";
  try {
    said = res.json<{ error?: string }>().error ?? "";
  } catch {
  }
  const reset = res.headers["x-ratelimit-reset"];
  return new SocialError(kindOfStatus(res.status, { wrote }), redact(said || `The server answered ${res.status}.`), reset ? new Date(reset) : undefined);
}

const authed = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, ...extra });

export async function readServer(host: string): Promise<MastodonServer> {
  const res = await socialRequest({ method: "GET", url: `https://${host}/api/v2/instance` });
  if (res.status !== 200) throw new SocialError(res.status === 404 ? "not_found" : "transient", "That server did not answer as a Mastodon server does.");
  const i = res.json<{
    version?: string;
    configuration?: {
      statuses?: { max_characters?: number; max_media_attachments?: number; characters_reserved_per_url?: number };
      media_attachments?: { image_size_limit?: number; description_limit?: number; video_size_limit?: number; video_matrix_limit?: number; video_frame_rate_limit?: number };
    };
  }>();
  const s = i.configuration?.statuses ?? {};
  const m = i.configuration?.media_attachments ?? {};
  return {
    host,
    version: i.version ?? "0",
    limits: {
      ...(s.max_characters ? { textMax: s.max_characters } : {}),
      ...(s.characters_reserved_per_url ? { urlLength: s.characters_reserved_per_url } : {}),
      ...(s.max_media_attachments ? { imagesMax: s.max_media_attachments } : {}),
      ...(m.image_size_limit ? { imageBytes: m.image_size_limit } : {}),
      ...(m.description_limit ? { altMax: m.description_limit } : {}),
      ...(m.video_size_limit ? { videoBytes: m.video_size_limit } : {}),
      // A server refuses a video past them.
      ...(m.video_matrix_limit ? { videoPixels: m.video_matrix_limit } : {}),
      ...(m.video_frame_rate_limit ? { videoFrameRate: m.video_frame_rate_limit } : {}),
    },
  };
}

/** 4.3 brought the `profile` scope and PKCE. */
export function atLeast(version: string, major: number, minor: number): boolean {
  const [a, b] = version.split(/[.+-]/).map((n) => Number.parseInt(n, 10));
  return (a ?? 0) > major || ((a ?? 0) === major && (b ?? 0) >= minor);
}

/**
 * A server fixes an app's scopes when it registers it, so Growth's app is registered with the company's set, and a
 * narrower registration is made again (`../connect.ts`).
 */
export const scopesFor = (version: string, whose: "company" | "own" = "company"): string[] => [
  "write:statuses",
  "write:media",
  "read:statuses",
  // Only the company's accounts are read by listening; a person's own never are.
  ...(whose === "company" ? ["read:notifications", "read:search"] : []),
  atLeast(version, 4, 3) ? "profile" : "read:accounts",
];

/** Once per server. */
export async function registerApp(host: string, input: { name: string; redirectUri: string; website: string; scopes: string[] }): Promise<{ clientId: string; clientSecret: string }> {
  const res = await socialRequest({
    method: "POST",
    url: `https://${host}/api/v1/apps`,
    headers: JSON_HEADERS,
    body: JSON.stringify({ client_name: input.name, redirect_uris: input.redirectUri, scopes: input.scopes.join(" "), website: input.website }),
  });
  if (res.status !== 200) throw await failure(res, true);
  const app = res.json<{ client_id?: string; client_secret?: string }>();
  if (!app.client_id || !app.client_secret) throw new SocialError("refused", "The server did not register the app.");
  return { clientId: app.client_id, clientSecret: app.client_secret };
}

export async function exchange(host: string, input: { clientId: string; clientSecret: string; code: string; redirectUri: string; verifier: string | null; scopes: string[] }): Promise<{ token: string; scopes: string[] }> {
  const res = await socialRequest({
    method: "POST",
    url: `https://${host}/oauth/token`,
    headers: JSON_HEADERS,
    body: JSON.stringify({
      grant_type: "authorization_code",
      code: input.code,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: input.redirectUri,
      scope: input.scopes.join(" "),
      ...(input.verifier ? { code_verifier: input.verifier } : {}),
    }),
  });
  if (res.status !== 200) throw await failure(res, true);
  const answer = res.json<{ access_token?: string; scope?: string }>();
  if (!answer.access_token) throw new SocialError("auth", "The server did not give a token.");
  // May be less than what was asked.
  return { token: answer.access_token, scopes: answer.scope ? answer.scope.split(/\s+/).filter(Boolean) : input.scopes };
}

/** Mastodon 4.3 and later answer them, else null. */
export async function tokenScopes(host: string, creds: MastodonCredentials): Promise<string[] | null> {
  try {
    const res = await socialRequest({ method: "GET", url: `https://${host}/api/v1/apps/verify_credentials`, headers: authed(creds.token) });
    if (res.status !== 200) return null;
    const scopes = res.json<{ scopes?: unknown }>().scopes;
    return Array.isArray(scopes) && scopes.every((x) => typeof x === "string") ? (scopes as string[]) : null;
  } catch {
    return null;
  }
}

export async function identify(host: string, creds: MastodonCredentials, server?: MastodonServer): Promise<Identity> {
  const res = await socialRequest({ method: "GET", url: `https://${host}/api/v1/accounts/verify_credentials`, headers: authed(creds.token) });
  if (res.status !== 200) throw await failure(res, false);
  const a = res.json<{ id: string; username: string; acct?: string; display_name?: string; url?: string }>();
  const limits = server?.limits ?? (await readServer(host)).limits;
  return { remoteId: a.id, handle: `@${a.username}@${host}`, displayName: a.display_name ?? "", profileUrl: a.url ?? `https://${host}/@${a.username}`, server: host, limits };
}

export async function audience(host: string, creds: MastodonCredentials): Promise<Audience> {
  const res = await socialRequest({ method: "GET", url: `https://${host}/api/v1/accounts/verify_credentials`, headers: authed(creds.token) });
  if (res.status !== 200) throw await failure(res, false);
  const a = res.json<{ followers_count?: number; following_count?: number; statuses_count?: number }>();
  return { followers: counted(a.followers_count), following: counted(a.following_count), posts: counted(a.statuses_count) };
}

/** Less a margin: within it a resend is safe. */
export const IDEMPOTENCY_WINDOW_MS = 55 * 60_000;
const POLL_MS = 1_000;
const POLLS = 20;

async function uploadMedia(host: string, token: string, file: { bytes: Uint8Array; mime: string }, alt: string): Promise<string> {
  const boundary = `growth${Math.random().toString(16).slice(2)}`;
  const enc = new TextEncoder();
  const ext = file.mime === "image/png" ? "png" : file.mime === "image/gif" ? "gif" : file.mime === "image/webp" ? "webp" : "jpg";
  const head = enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="description"\r\n\r\n${alt}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="picture.${ext}"\r\nContent-Type: ${file.mime}\r\n\r\n`);
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + file.bytes.length + tail.length);
  body.set(head, 0);
  body.set(file.bytes, head.length);
  body.set(tail, head.length + file.bytes.length);
  const res = await socialRequest({ method: "POST", url: `https://${host}/api/v2/media`, headers: authed(token, { "content-type": `multipart/form-data; boundary=${boundary}` }), body, timeoutMs: 60_000 });
  if (res.status !== 200 && res.status !== 202) throw await failure(res, true);
  const id = res.json<{ id: string }>().id;
  if (res.status === 202) {
    // Still being processed: wait until the server says it is ready, within the job's own time.
    for (let i = 0; i < POLLS; i++) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const poll = await socialRequest({ method: "GET", url: `https://${host}/api/v1/media/${encodeURIComponent(id)}`, headers: authed(token) });
      if (poll.status === 200) return id;
      if (poll.status !== 206) throw await failure(poll, false);
    }
    throw new SocialError("transient", "The server took too long to process a picture.");
  }
  return id;
}

/** The media ids are kept in the target's stage, and the status carries the target's key as its Idempotency-Key. */
/** How long before a server is asked about a video again. */
export const VIDEO_POLL_MS = 10_000;

/**
 * The server answers 202 while it prepares it. Its id is kept in the stage the moment it is known, so a retry never
 * uploads it again.
 */
async function uploadVideo(host: string, token: string, r: Rendition, media: VideoBytes): Promise<string> {
  const v = r.video!;
  const files = v.coverImageId ? [{ name: "thumbnail", filename: "cover.jpg", ...(await media.cover(v.coverImageId)) }] : [];
  const form = multipartStream(v.alt ? [["description", v.alt]] : [], files, { name: "file", filename: "video.mp4", source: await media.video(v.videoId) });
  const res = await socialRequest({ method: "POST", url: `https://${host}/api/v2/media`, headers: authed(token, { "content-type": form.contentType }), body: form.body, timeoutMs: 25 * 60_000 });
  if (res.status !== 200 && res.status !== 202) throw await failure(res, false);
  return res.json<{ id: string }>().id;
}

/** Ready, still preparing (206), or refused with its words (422). */
async function videoReady(host: string, token: string, id: string, now: Date): Promise<Outcome | null> {
  const poll = await socialRequest({ method: "GET", url: `https://${host}/api/v1/media/${encodeURIComponent(id)}`, headers: authed(token) });
  if (poll.status === 200) return null;
  if (poll.status === 206) return { kind: "pending", detail: "The server is preparing the video; asked again in a few seconds.", retryAfter: new Date(now.getTime() + VIDEO_POLL_MS) };
  if (poll.status === 422) return { kind: "refused", detail: `The server could not prepare the video: ${(await failure(poll, false)).detail}` };
  throw await failure(poll, false);
}

export async function publish(host: string, creds: MastodonCredentials, r: Rendition, t: TargetCtx, bytesOf: BytesOf, videoOf?: VideoBytes, now: Date = new Date()): Promise<Outcome> {
  try {
    const stage = { ...t.stage } as { media?: string[]; video?: string };
    if (r.video) {
      if (!stage.video) {
        if (!videoOf) return { kind: "refused", detail: "The post's video could not be read." };
        stage.video = await uploadVideo(host, creds.token, r, videoOf);
        await t.saveStage(stage);
      }
      // Still preparing: the send comes back for it, never counted as a try.
      const waiting = await videoReady(host, creds.token, stage.video, now);
      if (waiting) return waiting;
      stage.media = [stage.video];
    }
    if (r.images.length && !stage.media) {
      const ids = [];
      for (const img of r.images) ids.push(await uploadMedia(host, creds.token, await bytesOf(img.imageId), img.alt));
      stage.media = ids;
      await t.saveStage(stage);
    }
    const res = await socialRequest({
      method: "POST",
      url: `https://${host}/api/v1/statuses`,
      headers: authed(creds.token, { ...JSON_HEADERS, "idempotency-key": t.key }),
      body: JSON.stringify({ status: r.text, ...(t.replyTo ? { in_reply_to_id: t.replyTo.parent.id } : {}), visibility: "public", ...(stage.media?.length ? { media_ids: stage.media } : {}), ...(r.langs[0] ? { language: r.langs[0] } : {}) }),
    });
    if (res.status !== 200) {
      const err = await failure(res, true);
      return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    }
    const s = res.json<{ id: string; url?: string; uri?: string; created_at?: string }>();
    return { kind: "published", remoteId: s.id, url: s.url ?? s.uri ?? `https://${host}/`, at: s.created_at ? new Date(s.created_at) : new Date() };
  } catch (err) {
    if (err instanceof SocialError) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    throw err;
  }
}

/**
 * Within the window the server still holds its key, so "absent" means "send it again with the same key"; after it,
 * Growth cannot tell.
 */
export function find(t: Pick<TargetCtx, "firstAttemptAt">, now: Date = new Date()): Found {
  return now.getTime() - t.firstAttemptAt.getTime() < IDEMPOTENCY_WINDOW_MS ? "absent" : "cannot_tell";
}

/**
 * With the account's token where it granted `read:search`, else as anyone may search, without asking the server to
 * look further. `acct` is the handle to type from that server.
 */
export async function searchAccounts(host: string, creds: MastodonCredentials | null, q: string, limit = 8): Promise<HandleChoice[]> {
  const withToken = !!creds?.token && !!creds.scopes?.includes("read:search");
  const query = new URLSearchParams({ q, type: "accounts", limit: String(limit), ...(withToken ? { resolve: "true" } : {}) });
  const res = await socialRequest({ method: "GET", url: `https://${host}/api/v2/search?${query.toString()}`, headers: withToken ? authed(creds!.token) : {} });
  if (res.status !== 200) throw await failure(res, false);
  return (res.json<{ accounts?: Array<{ acct?: string; display_name?: string }> }>().accounts ?? [])
    .filter((a): a is { acct: string; display_name?: string } => typeof a.acct === "string" && a.acct !== "")
    .map((a) => ({ handle: a.acct, name: a.display_name ?? "" }));
}

export async function figures(host: string, creds: MastodonCredentials, remoteIds: readonly string[]): Promise<FiguresRead> {
  const out: FiguresRead = new Map();
  for (const id of remoteIds) {
    const res = await socialRequest({ method: "GET", url: `https://${host}/api/v1/statuses/${encodeURIComponent(id)}`, headers: authed(creds.token) });
    // That post's alone: the others are still read.
    if (res.status === 404 || res.status === 410) {
      out.set(id, null);
      continue;
    }
    if (res.status !== 200) throw await failure(res, false);
    const s = res.json<{ favourites_count?: number; reblogs_count?: number; replies_count?: number; quotes_count?: number }>();
    out.set(id, { favourites: s.favourites_count ?? 0, boosts: s.reblogs_count ?? 0, replies: s.replies_count ?? 0, ...(s.quotes_count !== undefined ? { quotes: s.quotes_count } : {}) });
  }
  return out;
}

export type { CredentialCtx };

/** Sent with the comment's key as its Idempotency-Key. */
export async function comment(host: string, creds: MastodonCredentials, text: string, c: CommentCtx): Promise<Outcome> {
  try {
    const res = await socialRequest({
      method: "POST",
      url: `https://${host}/api/v1/statuses`,
      headers: authed(creds.token, { ...JSON_HEADERS, "idempotency-key": c.key }),
      body: JSON.stringify({ status: text, in_reply_to_id: c.postRemoteId, visibility: "public" }),
    });
    if (res.status !== 200) {
      const err = await failure(res, true);
      return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    }
    const st = res.json<{ id: string; url?: string; uri?: string; created_at?: string }>();
    return { kind: "published", remoteId: st.id, url: st.url ?? st.uri ?? `https://${host}/`, at: st.created_at ? new Date(st.created_at) : new Date() };
  } catch (err) {
    if (err instanceof SocialError) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    throw err;
  }
}

/** Within the key's window a resend under it is the same status ("absent"); after it, not known. */
export const findComment = (c: Pick<CommentCtx, "firstAttemptAt">, now: Date = new Date()): Found => find(c, now);
