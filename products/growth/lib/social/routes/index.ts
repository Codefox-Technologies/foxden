import type { Db } from "@/lib/db/client";
import { getObject } from "@/lib/storage";
import { credentialsOf, saveCredentials, type AccountRow } from "../accounts";
import { isSocialError, SocialError } from "../errors";
import { NETWORKS } from "../networks";
import * as bluesky from "../networks/bluesky.server";
import * as linkedin from "../networks/linkedin.server";
import * as mastodon from "../networks/mastodon.server";
import * as meta from "../networks/meta.server";
import { env } from "@/lib/config/env";
import type { Audience, CommentCtx, FiguresRead, Found, Outcome, Rendition, TargetCtx, VideoBytes } from "../networks/types";
import { pictureFor, publicPictures } from "../pictures";
import { limitsFor } from "../render";
import { reachOf, serviceOfAccount } from "../services";
import { TIKTOK_CHOOSE } from "../video-limits";
import { DOCUMENT_REFUSE, SENDS_PDF } from "../document-limits";
import { SERVICES } from "../services";
import * as fake from "./fake";

/**
 * A credential box that no longer opens is `auth` with `unreadable` set: the account is `unreadable`, never "not
 * connected".
 */

export class Unreadable extends SocialError {
  constructor() {
    super("auth", "The connection's sign-in cannot be read: reconnect the account.");
  }
}

function bytesFor(db: Db, account: AccountRow) {
  const limits = limitsFor(NETWORKS[account.network], account);
  return async (key: string): Promise<{ bytes: Uint8Array; mime: string }> => {
    if (key.startsWith("cards/")) return { bytes: new Uint8Array(await getObject(key)), mime: "image/jpeg" };
    return pictureFor(db, key, { maxBytes: limits.images.maxBytes, maxWidth: 2000 });
  };
}

/** Streamed in order, never held whole; its cover a JPEG under 8 MB, at most 1,920 wide. */
export function videoBytesFor(db: Db): VideoBytes {
  return {
    async video(videoId) {
      const { videoRow, videoStream } = await import("../videos");
      const row = await videoRow(db, videoId);
      if (!row || row.state !== "ready") throw new SocialError("refused", "The post's video is no longer in the library.");
      return {
        size: row.bytes,
        async *chunks() {
          const reader = videoStream(row).getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) return;
              yield value;
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
        },
      };
    },
    cover: (imageId) => pictureFor(db, imageId, { maxBytes: 8_000_000, maxWidth: 1920 }),
    async document(documentId) {
      const { documentRow, documentSource } = await import("../documents");
      const row = await documentRow(db, documentId);
      if (!row) throw new SocialError("refused", "The post's PDF is no longer kept.");
      return documentSource(row);
    },
  };
}

/** Video goes to LinkedIn, Facebook and Instagram through the company's posting service, never a direct connection. */
const NO_DIRECT_VIDEO: Outcome = { kind: "refused", detail: "Video goes to this network through the company's posting service; this account is connected directly." };

function creds<T extends object>(account: AccountRow): T {
  const opened = credentialsOf<T>(account);
  if (!opened) throw new Unreadable();
  return opened;
}

/**
 * None chosen, or another chosen since the account was added, is the account's to mend: never another service's key
 * on it.
 */
async function serviceFor(db: Db, account: AccountRow) {
  const { chosenService, ServiceChanged, serviceChangedWords, serviceOfAccount, serviceRouteFor, targetOf } = await import("../service-accounts");
  const chosen = await chosenService(db);
  const had = serviceOfAccount(account);
  if (!chosen || chosen.id !== had) throw new ServiceChanged(serviceChangedWords(had, chosen?.id ?? null));
  // Never one for the other's account.
  return { route: serviceRouteFor(chosen, account), key: chosen.key, target: targetOf(account) };
}

const asOutcome = (err: unknown): Outcome => {
  if (err instanceof Unreadable) return { kind: "auth", detail: err.detail, unreadable: true };
  const reason = (err as { brokenReason?: string } | null)?.brokenReason;
  if (isSocialError(err)) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, ...(reason ? { reason } : {}) };
  throw err;
};

export async function routePublish(db: Db, account: AccountRow, r: Rendition, t: TargetCtx): Promise<Outcome> {
  // A TikTok line goes only with who sees it as the person chose: never everyone by a route's default.
  if (r.network === "tiktok" && !r.privacy) return { kind: "refused", detail: TIKTOK_CHOOSE };
  // The renderer stops it earlier, before a release.
  if (r.document && (r.network !== "linkedin" || (account.route !== "fake" && account.route !== "service" && account.route !== "direct"))) return { kind: "refused", detail: DOCUMENT_REFUSE.network(NETWORKS[r.network].label) };
  if (account.route === "fake") return fake.publish(account, r, t, new Date(), videoBytesFor(db));
  try {
    if (account.route === "service") {
      const s = await serviceFor(db, account);
      // The renderer stops it earlier, before a release.
      if (r.parts?.length && reachOf(serviceOfAccount(account), account.network)?.thread !== true) return { kind: "refused", detail: "The posting service cannot post a thread there." };
      if (r.document && !SENDS_PDF.includes(s.route.id)) return { kind: "refused", detail: DOCUMENT_REFUSE.service(SERVICES[s.route.id].name, NETWORKS[r.network].label) };
      return await s.route.publish(s.key, s.target, r, t, bytesFor(db, account), new Date(), videoBytesFor(db));
    }
    if (account.network === "bluesky") {
      const ctx = { creds: creds<bluesky.BlueskyCredentials>(account), save: (c: bluesky.BlueskyCredentials) => saveCredentials(db, account.id, c) };
      return await bluesky.publish(ctx, r, t, bytesFor(db, account), new Date(), videoBytesFor(db));
    }
    if (account.network === "mastodon") return await mastodon.publish(account.server ?? "", creds<mastodon.MastodonCredentials>(account), r, t, bytesFor(db, account), videoBytesFor(db));
    if (r.video) return NO_DIRECT_VIDEO;
    if (account.network === "linkedin") return await linkedin.publish(account.remoteId, creds<linkedin.LinkedInCredentials>(account), r, t, bytesFor(db, account), videoBytesFor(db));
    if (account.network === "facebook") return await meta.publishPage(account.remoteId, creds<meta.MetaCredentials>(account), r, t, bytesFor(db, account));
    if (account.network === "instagram") return await meta.publishInstagram(account.remoteId, creds<meta.MetaCredentials>(account), r, t, (ids) => publicPictures(db, t.postId, account.id, ids, env().BASE_URL));
    return { kind: "forbidden", detail: "This network's posts are not published from here." };
  } catch (err) {
    return asOutcome(err);
  }
}

/** Found, absent (send again with the same key), or cannot tell. */
export async function routeFind(db: Db, account: AccountRow, t: TargetCtx, r?: Rendition): Promise<Found> {
  if (account.route === "fake") return fake.find(account, t, r);
  try {
    if (account.route === "service") {
      const s = await serviceFor(db, account);
      return await s.route.find(s.key, s.target, t);
    }
    if (account.network === "bluesky") {
      const ctx = { creds: creds<bluesky.BlueskyCredentials>(account), save: (c: bluesky.BlueskyCredentials) => saveCredentials(db, account.id, c) };
      return await bluesky.find(ctx, t);
    }
    if (account.network === "mastodon") return mastodon.find(t);
    if (account.network === "linkedin" && r) return await linkedin.find(account.remoteId, creds<linkedin.LinkedInCredentials>(account), r, t);
    if (account.network === "facebook" && r) return await meta.findPage(account.remoteId, creds<meta.MetaCredentials>(account), r, t);
    if (account.network === "instagram" && r) return await meta.findInstagram(account.remoteId, creds<meta.MetaCredentials>(account), r, t);
    return "cannot_tell";
  } catch (err) {
    if (err instanceof Unreadable || isSocialError(err)) return "cannot_tell";
    throw err;
  }
}

/** A service that reads figures by its own post id finds it in each post's stage (`stageOf`). */
export async function routeFigures(db: Db, account: AccountRow, remoteIds: readonly string[], publishedAt: (remoteId: string) => Date | null, now: Date = new Date(), stageOf: (remoteId: string) => Record<string, unknown> = () => ({})): Promise<FiguresRead> {
  if (account.route === "fake") return fake.figures(account, remoteIds, publishedAt, now);
  if (account.route === "service") {
    const s = await serviceFor(db, account);
    return s.route.figures(s.key, s.target, remoteIds.map((remoteId) => ({ remoteId, stage: stageOf(remoteId), at: publishedAt(remoteId) })));
  }
  if (account.network === "bluesky") return bluesky.figures(remoteIds);
  if (account.network === "mastodon") return mastodon.figures(account.server ?? "", creds<mastodon.MastodonCredentials>(account), remoteIds);
  if (account.network === "linkedin") return linkedin.figures(account.remoteId, creds<linkedin.LinkedInCredentials>(account), remoteIds);
  if (account.network === "facebook") return meta.pageFigures(creds<meta.MetaCredentials>(account), remoteIds);
  if (account.network === "instagram") return meta.instagramFigures(creds<meta.MetaCredentials>(account), remoteIds);
  throw new SocialError("forbidden", "This network's figures are not read from here.");
}

export async function routeAudience(db: Db, account: AccountRow, now: Date = new Date()): Promise<Audience> {
  if (account.route === "fake") return fake.audience(account, now);
  if (account.route === "service") {
    const s = await serviceFor(db, account);
    return s.route.audience(s.key, s.target, now);
  }
  if (account.route !== "direct") return { followers: null };
  if (account.network === "bluesky") return bluesky.audience(account.remoteId);
  if (account.network === "mastodon") return mastodon.audience(account.server ?? "", creds<mastodon.MastodonCredentials>(account));
  // Its follower count needs a scope Growth does not ask for.
  if (account.network === "linkedin" && account.kind === "page") return linkedin.pageAudience(account.remoteId, creds<linkedin.LinkedInCredentials>(account));
  if (account.network === "facebook" || account.network === "instagram") return meta.audience(account.remoteId, creds<meta.MetaCredentials>(account), account.network);
  return { followers: null };
}

export async function routeComment(db: Db, account: AccountRow, text: string, c: CommentCtx): Promise<Outcome> {
  if (account.route === "fake") return fake.comment(account, text, c);
  try {
    if (account.route === "service") return { kind: "refused", detail: "A first comment through the posting service travels with its post." };
    if (account.network === "bluesky") return await bluesky.comment({ creds: creds<bluesky.BlueskyCredentials>(account), save: (x: bluesky.BlueskyCredentials) => saveCredentials(db, account.id, x) }, text, c);
    if (account.network === "mastodon") return await mastodon.comment(account.server ?? "", creds<mastodon.MastodonCredentials>(account), text, c);
    if (account.network === "linkedin") return await linkedin.comment(account.remoteId, creds<linkedin.LinkedInCredentials>(account), text, c);
    if (account.network === "facebook" || account.network === "instagram") return await meta.comment(creds<meta.MetaCredentials>(account), text, c);
    return { kind: "forbidden", detail: "This network's comments are not posted from here." };
  } catch (err) {
    return asOutcome(err);
  }
}

/** Found, absent (send it again under its key), or cannot tell. */
export async function routeFindComment(db: Db, account: AccountRow, text: string, c: CommentCtx): Promise<Found> {
  if (account.route === "fake") return fake.findComment(account, text, c);
  try {
    if (account.network === "bluesky") return await bluesky.findComment({ creds: creds<bluesky.BlueskyCredentials>(account), save: (x: bluesky.BlueskyCredentials) => saveCredentials(db, account.id, x) }, text, c);
    if (account.network === "mastodon") return mastodon.findComment(c);
    if (account.network === "linkedin") return await linkedin.findComment(account.remoteId, creds<linkedin.LinkedInCredentials>(account), text, c);
    if (account.network === "facebook") return await meta.findComment(creds<meta.MetaCredentials>(account), text, c, { id: account.remoteId });
    if (account.network === "instagram") return await meta.findComment(creds<meta.MetaCredentials>(account), text, c, { username: account.handle.replace(/^@/, "") });
    return "cannot_tell";
  } catch (err) {
    if (err instanceof Unreadable || isSocialError(err)) return "cannot_tell";
    throw err;
  }
}
