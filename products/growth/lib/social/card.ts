import { HEAD } from "@/lib/brand/head";
import { putObject } from "@/lib/storage";
import { isSocialError, SocialError } from "./errors";
import { socialRequest, withSendDeadline, type SocialResponse } from "./http";
import { randomKey, reencodeFor } from "./pictures";

/**
 * `https:` only, through the guard, 5 seconds, the first 512 KB; a redirect is followed by hand at most three times,
 * each hop checked again. The picture is re-encoded under 1,000,000 bytes, the strictest network's thumb (Bluesky's).
 * A failure leaves no card; the link still goes in the post.
 */

export const CARD_LIMITS = { htmlBytes: 512 * 1024, imageBytes: 2 * 1024 * 1024, timeoutMs: 5_000, wholeMs: 6_000, hops: 3, thumbBytes: 1_000_000, thumbWidth: 1200 } as const;
export const CARD_FAILED = `${HEAD.name} could not read that page, so there is no card. The link still goes in the post.`;

export interface Card {
  title: string;
  description: string;
  /** The kept picture's object key, or null. */
  image: string | null;
}

async function follow(url: string, opts: { maxBytes: number; truncate?: boolean; accept: string }): Promise<{ res: SocialResponse; url: string }> {
  let at = url;
  for (let hop = 0; hop <= CARD_LIMITS.hops; hop++) {
    const res = await socialRequest({ method: "GET", url: at, headers: { accept: opts.accept }, timeoutMs: CARD_LIMITS.timeoutMs, maxBytes: opts.maxBytes, truncate: opts.truncate });
    const next = res.status >= 300 && res.status < 400 ? res.headers.location : undefined;
    if (!next) return { res, url: at };
    at = new URL(next, at).toString();
  }
  throw new SocialError("refused", "The page sends its visitors on too many times.");
}

const decode = (s: string) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, " ")
    .trim();

export function readCard(html: string): { title: string; description: string; image: string | null } {
  const head = html.slice(0, CARD_LIMITS.htmlBytes);
  const meta = (key: string): string | null => {
    for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
      const name = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
      const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
      if (name === key && content !== undefined) return decode(content);
    }
    return null;
  };
  const title = meta("og:title") ?? meta("twitter:title") ?? decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? "");
  const description = meta("og:description") ?? meta("twitter:description") ?? meta("description") ?? "";
  return { title: title.slice(0, 300), description: description.slice(0, 1000), image: meta("og:image") ?? meta("twitter:image") };
}

export async function fetchLinkCard(url: string): Promise<Card> {
  if (!/^https:\/\//i.test(url)) throw new SocialError("refused", "Only https addresses have a card.");
  // The whole read ends by one deadline, so a Save never waits longer on it.
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new SocialError("transient", "The page took too long to read.")), CARD_LIMITS.wholeMs);
  });
  try {
    return await Promise.race([withSendDeadline(Date.now() + CARD_LIMITS.wholeMs, () => readLinkCard(url)), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function readLinkCard(url: string): Promise<Card> {
  const page = await follow(url, { maxBytes: CARD_LIMITS.htmlBytes, truncate: true, accept: "text/html,application/xhtml+xml" });
  if (page.res.status !== 200) throw new SocialError("not_found", `The page answered ${page.res.status}.`);
  const found = readCard(page.res.text());
  if (!found.title) throw new SocialError("refused", "The page has no title.");
  let image: string | null = null;
  if (found.image) {
    try {
      const pic = await follow(new URL(found.image, page.url).toString(), { maxBytes: CARD_LIMITS.imageBytes, accept: "image/*" });
      if (pic.res.status === 200) {
        const jpeg = await reencodeFor(pic.res.body, { maxBytes: CARD_LIMITS.thumbBytes, maxWidth: CARD_LIMITS.thumbWidth });
        image = randomKey("cards");
        await putObject(image, jpeg.data);
      }
    } catch (err) {
      // The card goes without one.
      if (!isSocialError(err) && !(err instanceof Error && /unsupported image|Input buffer|pixel limit/i.test(err.message))) throw err;
      image = null;
    }
  }
  return { title: found.title, description: found.description, image };
}
