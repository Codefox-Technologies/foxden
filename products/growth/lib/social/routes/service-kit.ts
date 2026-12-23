import { kindOfStatus, redact, SocialError } from "../errors";
import type { SocialResponse } from "../http";
import type { Audience, FigureId, Figures, FiguresRead, Found, NetworkId, Outcome, Rendition, TargetCtx, VideoBytes, VideoSource } from "../networks/types";
import { socialRequest, type StreamBody } from "../http";
import { SERVICES, type ServiceId } from "../services";

/** Each route maps Growth's rendition to its service's API and nothing else. */

export interface ServiceAccount {
  /** Kept in `social_accounts.remote_id`. */
  serviceId: string;
  network: NetworkId;
  kind: "profile" | "page";
  name: string;
  url: string | null;
  needsReconnecting: boolean;
  /** To tell the same Page connected directly. */
  platformUserId: string | null;
  /** `personKey`, or null: the company's. */
  person: string | null;
  /** What the route needs again to post to it, kept in the account's `config`. */
  config: Record<string, unknown>;
}

export interface ServiceTarget {
  serviceAccountId: string;
  network: NetworkId;
  handle: string;
  config: Record<string, unknown>;
}

export interface FigureRead {
  remoteId: string;
  stage: Record<string, unknown>;
  /** The practice service's figures grow with it. */
  at?: Date | null;
}

export interface PersonPlace {
  key: string;
  name: string;
}

export type ConnectLink = { url: string } | { error: string };

export interface ServiceRoute {
  id: ServiceId;
  /** The only hosts its key may be sent to. */
  hosts: readonly string[];
  checkKey(key: string): Promise<{ works: boolean; detail: string | null }>;
  /** The company's and people's own. */
  listAccounts(key: string): Promise<ServiceAccount[]>;
  /** Throws `auth` when the service says to reconnect it there. */
  getAccount(key: string, a: ServiceTarget): Promise<ServiceAccount>;
  /** `videoOf`: streamed out of the store. */
  publish(key: string, a: ServiceTarget, r: Rendition, t: TargetCtx, bytesOf: (id: string) => Promise<{ bytes: Uint8Array; mime: string }>, now?: Date, videoOf?: VideoBytes): Promise<Outcome>;
  find(key: string, a: ServiceTarget, t: Pick<TargetCtx, "stage" | "firstAttemptAt" | "key">, now?: Date): Promise<Found>;
  figures(key: string, a: ServiceTarget, reads: readonly FigureRead[]): Promise<FiguresRead>;
  /** The account's counts now; `followers` null when the service gives none for it (`../audience.ts`). */
  audience(key: string, a: ServiceTarget, now?: Date): Promise<Audience>;
  /** One person's own place there is made first when missing. `back` is where it returns. */
  connectLink(key: string, opts: { person: PersonPlace | null; network: NetworkId | null; back: string }): Promise<ConnectLink>;
  connectsOneNetwork: boolean;
  /** Where the service lists them. */
  boards?(key: string, a: ServiceTarget): Promise<Array<{ id: string; name: string }>>;
  /** `none` when there was nothing; `byHand` names what a manager removes there when Growth cannot. */
  removePerson(key: string, person: PersonPlace): Promise<"removed" | "none" | { byHand: string }>;
}

/** All three services say 24 hours. */
export const KEY_KEEP_MS = 24 * 3_600_000;

/** Within its day the same key is the same post; past it nothing can tell. */
export const unseenFound = (t: Pick<TargetCtx, "firstAttemptAt">, now: Date): Found => (now.getTime() - t.firstAttemptAt.getTime() < KEY_KEEP_MS - 3_600_000 ? "absent" : "cannot_tell");

export const nameOf = (id: ServiceId): string => SERVICES[id].name;

/** Wherever in the body it puts them. */
export function said(res: SocialResponse): { message: string; code: string } {
  try {
    const b = res.json<{ error?: string | { message?: string; code?: string }; message?: string; code?: string; error_code?: string; details?: unknown }>();
    const e = typeof b.error === "object" && b.error ? b.error : null;
    return {
      message: e?.message || (typeof b.error === "string" ? b.error : "") || b.message || "",
      code: e?.code || b.error_code || b.code || "",
    };
  } catch {
    return { message: "", code: "" };
  }
}

/** A throttle or a repeat still in progress waits; a plan that does not cover it is forbidden; the rest by its status. */
export function failure(id: ServiceId, res: SocialResponse, wrote: boolean, opts: { reconnect?: readonly string[]; wait?: readonly string[] } = {}): SocialError {
  const name = nameOf(id);
  const s = said(res);
  const words = redact(s.message || `${name} answered ${res.status}.`);
  if (res.status === 429 || (opts.wait ?? []).includes(s.code)) {
    const wait = Number(res.headers["retry-after"] ?? "60");
    return new SocialError("rate_limited", words, new Date(Date.now() + (Number.isFinite(wait) && wait > 0 ? wait : 60) * 1000), s.code || undefined);
  }
  if ((opts.reconnect ?? []).includes(s.code)) return new SocialError("auth", `${name} says: ${words}`, undefined, s.code);
  if (res.status === 402) return new SocialError("forbidden", `${name} says its balance or plan does not cover this: ${words}`, undefined, s.code || undefined);
  return new SocialError(kindOfStatus(res.status, { wrote }), words, undefined, s.code || undefined);
}

/** Asked again in a minute, under the same key and stage, never resent. */
export const pending = (id: ServiceId, now: Date): Outcome => ({ kind: "pending", detail: `${nameOf(id)} has it and is still publishing it; asked again in a minute.`, retryAfter: new Date(now.getTime() + 60_000) });

export const refusedBy = (id: ServiceId, words: string | null | undefined, auth = false, errorCode?: string): Outcome => ({ kind: auth ? "auth" : "refused", detail: `${nameOf(id)} says: ${redact(words || `${nameOf(id)} could not publish it.`)}`, ...(errorCode ? { errorCode } : {}) });

export function outcomeOfError(err: unknown): Outcome {
  if (err instanceof SocialError) return { kind: err.kind, detail: err.detail, retryAfter: err.retryAfter, errorCode: err.errorCode };
  throw err;
}

export const NO_AUDIENCE_ON_PLAN = "The posting service's plan does not include follower figures.";

/** The network builds a link's card from the address, so an address not in the text is added. */
export function contentOf(r: Rendition): string {
  const url = r.card?.url ?? r.link;
  if (!url || r.text.includes(url) || r.network === "pinterest") return r.text;
  return `${r.text}\n\n${url}`.trim();
}

/** A figure the service names that the network does not list is left out rather than shown under a wrong word. */
const SAME: Record<string, FigureId> = {
  views: "views",
  impressions: "impressions",
  reach: "reach",
  likes: "likes",
  comments: "comments",
  shares: "shares",
  saves: "saves",
  saved: "saves",
  clicks: "clicks",
  replies: "comments",
  reposts: "shares",
  retweets: "shares",
  score: "likes",
};
const BY_NETWORK: Partial<Record<NetworkId, Record<string, FigureId>>> = {
  linkedin: { impressions: "impressions", reach: "members_reached", likes: "reactions", reactions: "reactions", comments: "comments", shares: "reposts", clicks: "clicks" },
  facebook: { views: "views", impressions: "views", reach: "unique_views", likes: "reactions", reactions: "reactions", comments: "comments", shares: "shares" },
  instagram: { views: "views", reach: "reach", likes: "likes", comments: "comments", saves: "saves", saved: "saves", shares: "shares" },
};

export function figuresOf(network: NetworkId, metrics: Record<string, unknown> | null | undefined, shown: readonly FigureId[]): Figures {
  const out: Figures = {};
  const names = BY_NETWORK[network] ?? SAME;
  for (const [from, value] of Object.entries(metrics ?? {})) {
    const to = names[from];
    if (to && typeof value === "number" && shown.includes(to) && out[to] === undefined) out[to] = value;
  }
  return out;
}

export function multipart(fields: ReadonlyArray<[string, string]>, files: ReadonlyArray<{ name: string; filename: string; mime: string; bytes: Uint8Array }> = []): { body: Uint8Array; contentType: string } {
  const boundary = `growth-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const esc = (s: string) => s.replace(/"/g, "%22").replace(/\r|\n/g, " ");
  for (const [name, value] of fields) parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(name)}"\r\n\r\n${value}\r\n`));
  for (const f of files) {
    parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(f.name)}"; filename="${esc(f.filename)}"\r\nContent-Type: ${f.mime}\r\n\r\n`));
    parts.push(f.bytes);
    parts.push(enc.encode("\r\n"));
  }
  parts.push(enc.encode(`--${boundary}--\r\n`));
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    body.set(p, at);
    at += p.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** The fields and small files first, then the video's parts as they are read, its exact length said up front. */
export function multipartStream(fields: ReadonlyArray<[string, string]>, files: ReadonlyArray<{ name: string; filename: string; mime: string; bytes: Uint8Array }>, video: { name: string; filename: string; mime?: string; source: VideoSource }): { body: StreamBody; contentType: string } {
  const head = multipart(fields, files);
  const boundary = head.contentType.slice(head.contentType.indexOf("boundary=") + "boundary=".length);
  const enc = new TextEncoder();
  // Without their closing line: the video's part follows, then the close.
  const before = head.body.subarray(0, head.body.length - enc.encode(`--${boundary}--\r\n`).length);
  const open = enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${video.name}"; filename="${video.filename}"\r\nContent-Type: ${video.mime ?? "video/mp4"}\r\n\r\n`);
  const close = enc.encode(`\r\n--${boundary}--\r\n`);
  return {
    contentType: head.contentType,
    body: {
      length: before.length + open.length + video.source.size + close.length,
      async *chunks() {
        yield before;
        yield open;
        yield* video.source.chunks();
        yield close;
      },
    },
  };
}

/** Streamed, without the key. */
export async function putVideo(url: string, source: VideoSource): Promise<void> {
  const put = await socialRequest({ method: "PUT", url, headers: { "content-type": "video/mp4" }, body: { length: source.size, chunks: () => source.chunks() }, timeoutMs: 25 * 60_000 });
  if (put.status !== 200 && put.status !== 201) throw new SocialError(kindOfStatus(put.status, { wrote: false }), "The posting service's storage did not take the video.");
}

/** Streamed, without any key. */
export async function putDocument(url: string, source: VideoSource, headers: Record<string, string> = {}, allow?: readonly string[]): Promise<void> {
  const put = await socialRequest({ method: "PUT", url, headers: { "content-type": "application/pdf", ...headers }, body: { length: source.size, chunks: () => source.chunks() }, timeoutMs: 10 * 60_000, ...(allow ? { allow } : {}) });
  if (put.status !== 200 && put.status !== 201) throw new SocialError(kindOfStatus(put.status, { wrote: false }), "The storage did not take the PDF.");
}

export async function documentOf(videoOf: VideoBytes | undefined, documentId: string): Promise<VideoSource> {
  if (!videoOf?.document) throw new SocialError("refused", "The post's PDF could not be read.");
  return videoOf.document(documentId);
}

export const documentFileName = (name: string) => `${name.replace(/[^\p{L}\p{N} ._-]+/gu, " ").trim().slice(0, 100) || "document"}.pdf`;

export function videoSourceOf(videoOf: VideoBytes | undefined): VideoBytes {
  if (!videoOf) throw new SocialError("refused", "The post's video could not be read.");
  return videoOf;
}

export const pictureName = (mime: string, i: number) => `picture-${i + 1}.${mime === "image/png" ? "png" : mime === "image/gif" ? "gif" : mime === "image/webp" ? "webp" : "jpg"}`;

export type { TargetCtx };
