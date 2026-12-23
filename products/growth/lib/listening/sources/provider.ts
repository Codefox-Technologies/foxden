import { randomBytes } from "node:crypto";
import { verifyHmacHex } from "@codefox/shared/contracts/hmac.ts";
import type { Refused } from "@/lib/access/manage";
import { urlKeyOf } from "../url-key";
import type { Candidate } from "./types";

/**
 * A data provider a customer buys from and plugs in (listening's DESIGN 5.9): a signed door any provider, or a small
 * forwarder the company runs, posts batches of mentions to. Growth mints the door's secret once and shows it once; each
 * batch is signed `X-Growth-Signature: t=<unix>,v1=<HMAC-SHA256 over "<t>.<body>">` (300 seconds of skew), checked
 * before anything else and before the door's limit (60 batches a minute a provider); the same mention posted twice is
 * stored once. Every field but id, url and published_at is optional, because providers often may pass on no more: a
 * mention with no words is matched on what it has (a handle, a link) or counts for the watch items the provider was
 * set up for, is drawn as a link, and never goes to the AI. Codefox resells nothing: the licence is the customer's.
 */

export const PROVIDER_PREFIX = "provider:";
export { SIGNATURE_HEADER } from "./words";
export const PROVIDER_LIMITS = { batch: 100, perMinute: 60, skewSeconds: 300, bodyBytes: 2_000_000, name: 60, slug: 40, keepHoursMax: 365 * 24 } as const;

/** None of it secret. */
export interface ProviderConfig {
  terms_url?: string;
  licence_by?: string;
  licence_at?: string;
  /** Counted for a mention with no words; empty: every item that is on. */
  watch_item_ids?: string[];
  /** Its door refuses from then; its mentions stay. */
  removed_at?: string;
}

export interface ProviderSecrets {
  secret: string;
}

export function slugOf(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, PROVIDER_LIMITS.slug)
    .replace(/-+$/g, "");
  return slug || "provider";
}

export const isSlug = (v: string) => /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(v);

export const mintProviderSecret = () => randomBytes(32).toString("base64url");

/** The signature header's parts: `t=<unix>,v1=<hex>`, or null. */
export function signatureParts(header: string | null): { t: string; v1: string } | null {
  if (!header) return null;
  const parts = Object.fromEntries(
    header
      .split(",")
      .map((p) => p.trim().split("="))
      .filter((kv) => kv.length === 2)
      .map(([k, v]) => [k!.trim(), v!.trim()]),
  );
  return typeof parts.t === "string" && typeof parts.v1 === "string" ? { t: parts.t, v1: parts.v1 } : null;
}

/** Never throws; every failure looks the same. */
export function verifyPush(secret: string, body: string, header: string | null, now: Date = new Date()): boolean {
  const sig = signatureParts(header);
  if (!sig) return false;
  return verifyHmacHex({ secret, body, header: sig.v1, timestampWindow: { timestamp: sig.t, seconds: PROVIDER_LIMITS.skewSeconds, now } });
}

export interface PushedMention {
  id: string;
  url: string;
  publishedAt: Date;
  network: string | null;
  words: string | null;
  title: string | null;
  lang: string | null;
  author: { name: string | null; handle: string | null; key: string | null } | null;
  reach: Record<string, number> | null;
}

export interface PushedBatch {
  batchId: string;
  mentions: PushedMention[];
}

export const PUSH_REFUSE = {
  shape: "The body is a JSON object: { batch_id, mentions: [...] }.",
  batchId: "batch_id is a string of 1 to 200 characters.",
  mentions: `mentions is a list of 1 to ${PROVIDER_LIMITS.batch} mentions.`,
  mention: (i: number, why: string) => `mentions[${i}]: ${why}`,
} as const;

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** Every mention needs its id, an http(s) url and a published_at. */
export function readBatch(raw: unknown): Refused | PushedBatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: PUSH_REFUSE.shape };
  const r = raw as Record<string, unknown>;
  if (typeof r.batch_id !== "string" || !r.batch_id.trim() || r.batch_id.length > 200) return { error: PUSH_REFUSE.batchId };
  if (!Array.isArray(r.mentions) || !r.mentions.length || r.mentions.length > PROVIDER_LIMITS.batch) return { error: PUSH_REFUSE.mentions };
  const out: PushedMention[] = [];
  for (const [i, m] of r.mentions.entries()) {
    if (!m || typeof m !== "object" || Array.isArray(m)) return { error: PUSH_REFUSE.mention(i, "a mention is an object") };
    const x = m as Record<string, unknown>;
    const id = str(x.id, 500);
    if (!id) return { error: PUSH_REFUSE.mention(i, "id is required") };
    const url = str(x.url, 2_000);
    if (!url || !/^https?:\/\//i.test(url)) return { error: PUSH_REFUSE.mention(i, "url is an http or https address") };
    const at = typeof x.published_at === "string" ? new Date(x.published_at) : null;
    if (!at || Number.isNaN(at.getTime())) return { error: PUSH_REFUSE.mention(i, "published_at is an ISO 8601 time") };
    const a = x.author && typeof x.author === "object" && !Array.isArray(x.author) ? (x.author as Record<string, unknown>) : null;
    const reach =
      x.reach && typeof x.reach === "object" && !Array.isArray(x.reach)
        ? Object.fromEntries(Object.entries(x.reach as Record<string, unknown>).filter(([k, v]) => /^[a-z_]{1,40}$/.test(k) && typeof v === "number" && Number.isFinite(v)).slice(0, 10)) as Record<string, number>
        : null;
    out.push({
      id,
      url,
      publishedAt: at,
      network: str(x.network, 40)?.toLowerCase() ?? null,
      words: str(x.words, 5_000),
      title: str(x.title, 1_000),
      lang: str(x.lang, 12),
      author: a ? { name: str(a.name, 200), handle: str(a.handle, 200), key: str(a.key, 300) } : null,
      reach: reach && Object.keys(reach).length ? reach : null,
    });
  }
  return { batchId: r.batch_id.trim(), mentions: out };
}

/** With no words and no title it is matched on what it has, else it counts for `forItems`. */
export function candidateOfPushed(m: PushedMention, slug: string, label: string, forItems: readonly string[], keepHours: number | null): Candidate {
  const network = m.network;
  const handle = m.author?.handle ?? null;
  // Always the provider's own: a key it sends can never be another source's author, so Forget on its row reaches its
  // rows alone. The same author on a network is still refused when forgotten there (`forgottenAs`).
  const raw = m.author?.key ?? null;
  const key = raw ? `provider:${slug}:${raw}` : null;
  const forgottenAs = raw && network && !raw.startsWith(`${network}:`) ? `${network}:${raw}` : raw && raw.includes(":") ? raw : null;
  return {
    remoteId: m.id,
    url: m.url,
    urlKey: !network ? urlKeyOf(m.url) : null,
    title: m.title,
    words: m.words,
    lang: m.lang,
    network: null,
    author: m.author ? { name: m.author.name, handle, url: null, key } : null,
    outlet: null,
    publishedAt: m.publishedAt,
    reach: m.reach,
    links: [m.url],
    mentions: [],
    ...(keepHours ? { keepHours } : {}),
    ...(forgottenAs ? { forgottenAs } : {}),
    ...(!m.words && !m.title && forItems.length ? { forItems: { ids: forItems, why: label } } : {}),
  };
}
