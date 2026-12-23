import type { LinkKind, Untracked } from "@/lib/db/schema";
import type { EmailDocument } from "@/lib/design/document";
import { renderEmail, type LinkHook, type LinkPlace } from "@/lib/design/render";
import type { FrozenAsks } from "@/lib/feedback/ask-shapes";
import { newId } from "@/lib/ids";
import { clickUrl } from "./tokens";

/**
 * A campaign's links, read once when its send starts. Every link a reader can follow becomes one `campaign_links`
 * row, and a tracked one is written in each copy as `/c/<token>`. Three kinds are left exactly as written:
 * - a link whose visible words are themselves a web address: mail apps and the suite's lint would read it as a
 * disguised link;
 * - a mail or telephone link;
 * - the footer's unsubscribe link and the preferences page, which the renderer never passes to the hook.
 */

export interface FrozenLink {
  id: string;
  position: number;
  blockId: string;
  kind: LinkKind;
  href: string;
  words: string;
  untracked: Untracked | null;
}

export interface FrozenTracking {
  links: FrozenLink[];
  /** False when the send went without the open image; absent on every older send: it had one. */
  opens?: false;
}

/**
 * Words that read as a web address: a scheme, a leading `www.` or a host with a path. The same reading as the
 * suite's lint (`html.link-mismatch` in `@codefox/shared/email/lint.ts`): keep the two the same.
 */
export function wordsAreAnAddress(words: string): boolean {
  return /^(?:https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)|(www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+)|([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=\/))(?:[/:?#]\S*)?$/i.test(words.trim());
}

const isMail = (href: string): boolean => /^(mailto|tel):/i.test(href);
const keyOf = (blockId: string, href: string): string => `${blockId}|${href}`;

/** Never for a picture, whose alt text is not a link's words. */
const addressWords = (place: LinkPlace): boolean => place.kind !== "image" && wordsAreAnAddress(place.words ?? "");

/**
 * One per block and address, in the order a reader meets them. Ids are minted here; the rows are written with the
 * send's start.
 */
export function linksOf(documents: EmailDocument | readonly EmailDocument[], asks?: FrozenAsks): FrozenLink[] {
  const found = new Map<string, FrozenLink>();
  // Neighbouring runs of one link (a bold word inside it) are one set of words; its first occurrence names it.
  let current: string | null = null;
  const named = new Set<string>();
  const record: LinkHook = (href, place) => {
    if (place.part !== "html") return href;
    const key = keyOf(place.blockId, href);
    let link = found.get(key);
    if (!link) {
      link = { id: newId("lnk"), position: found.size + 1, blockId: place.blockId, kind: place.kind, href, words: "", untracked: isMail(href) ? "mail" : null };
      found.set(key, link);
    }
    if (!link.untracked && addressWords(place)) link.untracked = "address";
    if (current !== key) {
      if (current) named.add(current);
      current = key;
    }
    if (!named.has(key)) link.words += place.words ?? "";
    return href;
  };
  // Every block, whoever it shows to, and every version of a test: one row per block and address across them. A
  // reader's own addresses (a survey's numbers) never pass the hook.
  for (const document of Array.isArray(documents) ? documents : [documents]) {
    current = null;
    renderEmail(document as EmailDocument, { companyAccent: null, company: { name: "", address: null }, baseUrl: "https://growth.invalid", unsubscribeUrl: "https://growth.invalid/u/x", values: {}, link: record, show: "every", ...(asks ? { asks } : {}) }, { lint: false });
  }
  return [...found.values()].map((l) => ({ ...l, words: l.words.replace(/\s+/g, " ").trim().slice(0, 300) }));
}

/**
 * The hook one recipient's copy is rendered with. Asked again for each written run, so a run whose words are an
 * address is never rewritten.
 */
export function trackingHook(tracking: FrozenTracking, contactId: string, baseUrl: string): LinkHook {
  const byKey = new Map(tracking.links.filter((l) => !l.untracked).map((l) => [keyOf(l.blockId, l.href), l.id]));
  return (href, place) => {
    const linkId = byKey.get(keyOf(place.blockId, href));
    if (!linkId || addressWords(place)) return href;
    return clickUrl({ linkId, contactId }, baseUrl);
  };
}
