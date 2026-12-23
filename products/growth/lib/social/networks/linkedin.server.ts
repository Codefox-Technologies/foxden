import { kindOfStatus, redact, SocialError } from "../errors";
import { JSON_HEADERS, socialRequest, type SocialResponse } from "../http";
import type { BytesOf } from "./bluesky.server";
import { documentOf, putDocument } from "../routes/service-kit";
import { littleText } from "./linkedin";
import { counted, type Audience, type CommentCtx, type Figures, type Found, type Identity, type Outcome, type Rendition, type TargetCtx, VideoBytes } from "./types";

/**
 * Two apps, because LinkedIn requires the Community Management API to be alone on its app. Tokens last 60 days;
 * refresh tokens come only to some approved partners. LinkedIn offers no retry key: a page's posts can be matched on
 * the exact text, a profile's cannot be read back, so a profile target whose answer was lost is "not known".
 */

/** YYYYMM. LinkedIn supports each for at least a year, so move it on before then. */
export const LINKEDIN_VERSION = "202611";
export const LINKEDIN_HOSTS = ["https://api.linkedin.com", "https://www.linkedin.com"] as const;
export const AUTHORIZE = "https://www.linkedin.com/oauth/v2/authorization";
const TOKEN = "https://www.linkedin.com/oauth/v2/accessToken";
const API = "https://api.linkedin.com";

export const PROFILE_SCOPES = ["openid", "profile", "w_member_social"] as const;
export const PAGE_SCOPES = ["w_organization_social", "r_organization_social", "rw_organization_admin"] as const;

export interface LinkedInCredentials {
  accessToken: string;
  refreshToken?: string | null;
  scope?: string;
}

const rest = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, "linkedin-version": LINKEDIN_VERSION, "x-restli-protocol-version": "2.0.0", ...extra });

function failure(res: SocialResponse, wrote: boolean): SocialError {
  let said = "";
  let code: string | undefined;
  try {
    const body = res.json<{ message?: string; code?: string; serviceErrorCode?: number; error_description?: string; error?: string }>();
    code = body.code;
    said = [body.code, body.message ?? body.error_description ?? body.error].filter(Boolean).join(": ");
  } catch {
  }
  const retry = res.headers["retry-after"] ? new Date(Date.now() + Number(res.headers["retry-after"]) * 1000) : undefined;
  return new SocialError(kindOfStatus(res.status, { wrote }), redact(said || `LinkedIn answered ${res.status}.`), retry, code);
}

export async function exchange(input: { clientId: string; clientSecret: string; code: string; redirectUri: string }): Promise<{ creds: LinkedInCredentials; expiresAt: Date | null }> {
  const body = new URLSearchParams({ grant_type: "authorization_code", code: input.code, client_id: input.clientId, client_secret: input.clientSecret, redirect_uri: input.redirectUri }).toString();
  const res = await socialRequest({ method: "POST", url: TOKEN, headers: { "content-type": "application/x-www-form-urlencoded" }, body, allow: LINKEDIN_HOSTS });
  if (res.status !== 200) throw failure(res, true);
  const t = res.json<{ access_token?: string; expires_in?: number; refresh_token?: string; scope?: string }>();
  if (!t.access_token) throw new SocialError("auth", "LinkedIn did not give a token.");
  return { creds: { accessToken: t.access_token, refreshToken: t.refresh_token ?? null, scope: t.scope }, expiresAt: t.expires_in ? new Date(Date.now() + t.expires_in * 1000) : null };
}

export async function checkApp(input: { clientId: string; clientSecret: string; redirectUri: string }): Promise<{ works: boolean; detail: string | null }> {
  const body = new URLSearchParams({ grant_type: "authorization_code", code: "growth-check", client_id: input.clientId, client_secret: input.clientSecret, redirect_uri: input.redirectUri }).toString();
  const res = await socialRequest({ method: "POST", url: TOKEN, headers: { "content-type": "application/x-www-form-urlencoded" }, body, allow: LINKEDIN_HOSTS });
  const said = (() => {
    try {
      return res.json<{ error?: string; error_description?: string }>();
    } catch {
      return {};
    }
  })();
  // The made-up code is refused either way; only a wrong id or secret is `invalid_client`.
  if (res.status === 401 || said.error === "invalid_client") return { works: false, detail: redact(said.error_description ?? "LinkedIn does not know this app's id and secret.") };
  return { works: true, detail: null };
}

export async function identifyProfile(creds: LinkedInCredentials, expiresAt: Date | null = null): Promise<Identity> {
  const res = await socialRequest({ method: "GET", url: `${API}/v2/userinfo`, headers: { authorization: `Bearer ${creds.accessToken}` }, allow: LINKEDIN_HOSTS });
  if (res.status !== 200) throw failure(res, false);
  const u = res.json<{ sub: string; name?: string; given_name?: string; family_name?: string }>();
  const name = u.name ?? [u.given_name, u.family_name].filter(Boolean).join(" ");
  return { remoteId: `urn:li:person:${u.sub}`, handle: name || "LinkedIn profile", displayName: name, profileUrl: null, tokenExpiresAt: expiresAt };
}

export async function identifyPage(urn: string, creds: LinkedInCredentials, expiresAt: Date | null): Promise<Identity> {
  const res = await socialRequest({ method: "GET", url: `${API}/rest/organizations/${encodeURIComponent(urn.split(":").pop()!)}`, headers: rest(creds.accessToken), allow: LINKEDIN_HOSTS });
  if (res.status !== 200) throw failure(res, false);
  const o = res.json<{ localizedName?: string; vanityName?: string }>();
  return { remoteId: urn, handle: o.localizedName ?? urn, displayName: o.localizedName ?? "", profileUrl: o.vanityName ? `https://www.linkedin.com/company/${o.vanityName}/` : null, tokenExpiresAt: expiresAt };
}

/** `networkSizes`, under rw_organization_admin, which connecting pages already asks. */
export async function pageAudience(urn: string, creds: LinkedInCredentials): Promise<Audience> {
  const res = await socialRequest({ method: "GET", url: `${API}/rest/networkSizes/${encodeURIComponent(urn)}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`, headers: rest(creds.accessToken), allow: LINKEDIN_HOSTS });
  if (res.status !== 200) throw failure(res, false);
  return { followers: counted(res.json<{ firstDegreeSize?: number }>().firstDegreeSize) };
}

/** ADMINISTRATOR or CONTENT_ADMIN. */
export async function managedPages(creds: LinkedInCredentials): Promise<Array<{ urn: string; name: string; vanity: string | null }>> {
  const res = await socialRequest({ method: "GET", url: `${API}/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=100`, headers: rest(creds.accessToken), allow: LINKEDIN_HOSTS });
  if (res.status !== 200) throw failure(res, false);
  const acls = res.json<{ elements?: Array<{ organization: string; role: string; state?: string }> }>().elements ?? [];
  const urns = [...new Set(acls.filter((a) => a.role === "ADMINISTRATOR" || a.role === "CONTENT_ADMIN").map((a) => a.organization))];
  const out = [];
  for (const urn of urns) {
    const id = urn.split(":").pop()!;
    const org = await socialRequest({ method: "GET", url: `${API}/rest/organizations/${encodeURIComponent(id)}`, headers: rest(creds.accessToken), allow: LINKEDIN_HOSTS });
    const o = org.status === 200 ? org.json<{ localizedName?: string; vanityName?: string }>() : {};
    out.push({ urn, name: o.localizedName ?? urn, vanity: o.vanityName ?? null });
  }
  return out;
}

async function uploadImage(token: string, owner: string, file: { bytes: Uint8Array; mime: string }): Promise<string> {
  const init = await socialRequest({ method: "POST", url: `${API}/rest/images?action=initializeUpload`, headers: rest(token, JSON_HEADERS), body: JSON.stringify({ initializeUploadRequest: { owner } }), allow: LINKEDIN_HOSTS });
  if (init.status !== 200) throw failure(init, true);
  const v = init.json<{ value: { uploadUrl: string; image: string } }>().value;
  const up = await socialRequest({ method: "PUT", url: v.uploadUrl, headers: { authorization: `Bearer ${token}`, "content-type": file.mime }, body: file.bytes, allow: LINKEDIN_HOSTS, timeoutMs: 60_000 });
  if (up.status !== 200 && up.status !== 201) throw failure(up, true);
  return v.image;
}

async function uploadDocument(token: string, owner: string, media: VideoBytes | undefined, documentId: string): Promise<string> {
  const source = await documentOf(media, documentId);
  const init = await socialRequest({ method: "POST", url: `${API}/rest/documents?action=initializeUpload`, headers: rest(token, JSON_HEADERS), body: JSON.stringify({ initializeUploadRequest: { owner } }), allow: LINKEDIN_HOSTS });
  if (init.status !== 200) throw failure(init, true);
  const v = init.json<{ value: { uploadUrl: string; document: string } }>().value;
  await putDocument(v.uploadUrl, source, { authorization: `Bearer ${token}` }, LINKEDIN_HOSTS);
  return v.document;
}

/** Null when it does not say: a member's token may not be let read it, and then the post is sent as it is. */
async function documentStatus(token: string, urn: string): Promise<string | null> {
  const res = await socialRequest({ method: "GET", url: `${API}/rest/documents/${encodeURIComponent(urn)}`, headers: rest(token), allow: LINKEDIN_HOSTS });
  return res.status === 200 ? (res.json<{ status?: string }>().status ?? null) : null;
}

export function postBody(author: string, r: Rendition, images: string[], thumbnail: string | null, document: string | null = null): Record<string, unknown> {
  const content = document
    ? { media: { id: document, title: r.document?.title ?? "" } }
    : images.length === 1
    ? { media: { id: images[0], altText: r.images[0]?.alt ?? "" } }
    : images.length > 1
      ? { multiImage: { images: images.map((id, i) => ({ id, altText: r.images[i]?.alt ?? "" })) } }
      : r.card
        ? { article: { source: r.card.url, title: r.card.title.slice(0, 399), ...(r.card.description ? { description: r.card.description } : {}), ...(thumbnail ? { thumbnail, thumbnailAltText: r.card.title.slice(0, 399) } : {}) } }
        : null;
  return {
    author,
    commentary: littleText(r.text),
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    ...(content ? { content } : {}),
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
}

export const postLink = (urn: string) => `https://www.linkedin.com/feed/update/${urn}/`;

export async function publish(author: string, creds: LinkedInCredentials, r: Rendition, t: TargetCtx, bytesOf: BytesOf, media?: VideoBytes): Promise<Outcome> {
  try {
    const stage = { ...t.stage } as { images?: string[]; thumbnail?: string | null; document?: string };
    if (r.images.length && !stage.images) {
      const urns = [];
      for (const img of r.images) urns.push(await uploadImage(creds.accessToken, author, await bytesOf(img.imageId)));
      stage.images = urns;
      await t.saveStage(stage);
    }
    if (!r.images.length && r.card?.image && stage.thumbnail === undefined) {
      stage.thumbnail = await uploadImage(creds.accessToken, author, await bytesOf(r.card.image));
      await t.saveStage(stage);
    }
    if (r.document) {
      if (!stage.document) {
        stage.document = await uploadDocument(creds.accessToken, author, media, r.document.documentId);
        await t.saveStage(stage);
      }
      const status = await documentStatus(creds.accessToken, stage.document);
      if (status === "PROCESSING_FAILED") return { kind: "refused", detail: "LinkedIn could not prepare the PDF." };
      if (status === "PROCESSING" || status === "WAITING_UPLOAD") return { kind: "pending", detail: "LinkedIn is still preparing the PDF.", retryAfter: new Date(Date.now() + 60_000) };
    }
    const res = await socialRequest({ method: "POST", url: `${API}/rest/posts`, headers: rest(creds.accessToken, JSON_HEADERS), body: JSON.stringify(postBody(author, r, stage.images ?? [], stage.thumbnail ?? null, r.document ? (stage.document ?? null) : null)), allow: LINKEDIN_HOSTS });
    if (res.status === 201) {
      const urn = res.headers["x-restli-id"] ?? res.headers["x-linkedin-id"];
      if (!urn) return { kind: "in_doubt", detail: "LinkedIn took it but did not say its id." };
      return { kind: "published", remoteId: urn, url: postLink(urn), at: new Date() };
    }
    const err = failure(res, true);
    return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
  } catch (err) {
    if (err instanceof SocialError) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    throw err;
  }
}

/**
 * Matched on the exact text sent. A profile's posts cannot be read back (`r_member_social` is closed to new apps):
 * cannot tell.
 */
export async function find(author: string, creds: LinkedInCredentials, r: Rendition, t: Pick<TargetCtx, "firstAttemptAt">): Promise<Found> {
  if (!author.startsWith("urn:li:organization:")) return "cannot_tell";
  const res = await socialRequest({ method: "GET", url: `${API}/rest/posts?author=${encodeURIComponent(author)}&q=author&count=50&sortBy=CREATED`, headers: rest(creds.accessToken), allow: LINKEDIN_HOSTS });
  if (res.status !== 200) return "cannot_tell";
  const want = littleText(r.text);
  const since = t.firstAttemptAt.getTime() - 60_000;
  const hit = (res.json<{ elements?: Array<{ id: string; commentary?: string; createdAt?: number; publishedAt?: number }> }>().elements ?? []).find((p) => p.commentary === want && (p.createdAt ?? p.publishedAt ?? 0) >= since);
  return hit ? { found: { remoteId: hit.id, url: postLink(hit.id), at: new Date(hit.publishedAt ?? hit.createdAt ?? Date.now()) } } : "absent";
}

/** A profile's: none are given to apps. */
export async function figures(author: string, creds: LinkedInCredentials, remoteIds: readonly string[]): Promise<Map<string, Figures>> {
  const out = new Map<string, Figures>();
  if (!author.startsWith("urn:li:organization:") || !remoteIds.length) return out;
  const shares = remoteIds.filter((id) => id.startsWith("urn:li:share:"));
  const ugc = remoteIds.filter((id) => id.startsWith("urn:li:ugcPost:"));
  const list = (key: string, ids: string[]) => (ids.length ? `&${key}=List(${ids.map(encodeURIComponent).join(",")})` : "");
  const res = await socialRequest({ method: "GET", url: `${API}/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(author)}${list("shares", shares)}${list("ugcPosts", ugc)}`, headers: rest(creds.accessToken), allow: LINKEDIN_HOSTS });
  if (res.status !== 200) throw failure(res, false);
  for (const e of res.json<{ elements?: Array<{ share?: string; ugcPost?: string; totalShareStatistics: { impressionCount?: number; uniqueImpressionsCount?: number; clickCount?: number; likeCount?: number; commentCount?: number; shareCount?: number } }> }>().elements ?? []) {
    const id = e.share ?? e.ugcPost;
    if (!id) continue;
    const s = e.totalShareStatistics;
    out.set(id, { impressions: s.impressionCount ?? 0, members_reached: s.uniqueImpressionsCount ?? 0, reactions: s.likeCount ?? 0, comments: s.commentCount ?? 0, reposts: s.shareCount ?? 0, clicks: s.clickCount ?? 0 });
  }
  return out;
}

const commentsOf = (urn: string) => `${API}/rest/socialActions/${encodeURIComponent(urn)}/comments`;

/**
 * By the same actor. Its `message.text` is sent as written, never escaped as a post's commentary is. LinkedIn keeps
 * no key: a comment in doubt is looked for by its exact words.
 */
export async function comment(actor: string, creds: LinkedInCredentials, text: string, c: CommentCtx): Promise<Outcome> {
  try {
    const res = await socialRequest({ method: "POST", url: commentsOf(c.postRemoteId), headers: rest(creds.accessToken, JSON_HEADERS), body: JSON.stringify({ actor, object: c.postRemoteId, message: { text } }), allow: LINKEDIN_HOSTS });
    if (res.status === 201 || res.status === 200) {
      const body = (() => {
        try {
          return res.json<{ commentUrn?: string; id?: string }>();
        } catch {
          return {};
        }
      })();
      const id = body.commentUrn ?? body.id ?? res.headers["x-restli-id"] ?? `${c.postRemoteId}#comment`;
      return { kind: "published", remoteId: id, url: postLink(c.postRemoteId), at: new Date() };
    }
    const err = failure(res, true);
    return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
  } catch (err) {
    if (err instanceof SocialError) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
    throw err;
  }
}

/** By the same actor since the first attempt, with the exact words. */
export async function findComment(actor: string, creds: LinkedInCredentials, text: string, c: Pick<CommentCtx, "postRemoteId" | "firstAttemptAt">): Promise<Found> {
  const res = await socialRequest({ method: "GET", url: commentsOf(c.postRemoteId), headers: rest(creds.accessToken), allow: LINKEDIN_HOSTS });
  if (res.status !== 200) return "cannot_tell";
  const since = c.firstAttemptAt.getTime() - 60_000;
  const hit = (res.json<{ elements?: Array<{ id?: string; commentUrn?: string; actor?: string; message?: { text?: string }; created?: { time?: number } }> }>().elements ?? []).find((x) => x.actor === actor && x.message?.text === text && (x.created?.time ?? 0) >= since);
  return hit ? { found: { remoteId: hit.commentUrn ?? hit.id ?? `${c.postRemoteId}#comment`, url: postLink(c.postRemoteId), at: new Date(hit.created?.time ?? Date.now()) } } : "absent";
}
