/**
 * Client-safe: the composer, the renditions and the Bluesky route read the same rules, so what the composer says is
 * what goes. Bluesky links only a facet naming the account's DID; Mastodon and X read mentions out of the text;
 * LinkedIn needs its own markup with a URN, so a typed @name there is never a link.
 */

import { HEAD } from "@/lib/brand/head";

/** The text's start, or after a space, a bracket or a quote. Never inside an address. */
const START = String.raw`(?<=^|[\s([{"'“‘])`;

/**
 * Dot-separated labels, the last starting with a letter. An address (`sales@example.com`) and a path (`/@name.com`)
 * are never one, and a full stop after a handle is the sentence's.
 */
const BLUESKY_HANDLE = new RegExp(`${START}@((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?)(?![a-z0-9_@-])`, "giu");

/** `@name`, `@name.domain`, `@name@server`. */
const TYPED_AT = new RegExp(`${START}@([\\p{L}\\p{N}_](?:[\\p{L}\\p{N}_.-]*[\\p{L}\\p{N}_])?)(@[a-z0-9.-]+\\.[a-z]{2,})?`, "giu");

export interface TypedMention {
  /** In UTF-16 units, as the string counts. */
  at: number;
  /** Without the `@`. */
  handle: string;
}

export const blueskyMentions = (text: string): TypedMention[] =>
  [...text.matchAll(BLUESKY_HANDLE)].map((m) => ({ at: m.index, handle: m[1]! })).filter((m) => m.handle.length <= 253);

export const typedMentions = (text: string): Array<TypedMention & { server: string | null }> =>
  [...text.matchAll(TYPED_AT)].map((m) => ({ at: m.index, handle: m[1]!, server: m[2] ? m[2].slice(1) : null }));

/** Null where every one will be a link (or might, on Bluesky, once the handle is looked up as it goes). */
export function mentionAdvice(text: string, network: string): string | null {
  const typed = typedMentions(text);
  if (!typed.length) return null;
  const list = (names: string[]) => names.slice(0, 3).join(", ") + (names.length > 3 ? " and others" : "");
  if (network === "linkedin") return `LinkedIn shows a typed @name as plain text (${list(typed.map((m) => `@${m.handle}`))}): ${HEAD.name} cannot tag people or pages there.`;
  if (network === "bluesky") {
    const full = new Set(blueskyMentions(text).map((m) => m.at));
    const plain = typed.filter((m) => !full.has(m.at) || m.server);
    if (plain.length) return `On Bluesky only a full handle such as @name.bsky.social becomes a link: ${list(plain.map((m) => `@${m.handle}${m.server ? `@${m.server}` : ""}`))} will stay plain text, and so will a handle no Bluesky account has.`;
    return null;
  }
  if (network === "mastodon") {
    const local = typed.filter((m) => !m.server);
    if (local.length) return `On Mastodon ${list(local.map((m) => `@${m.handle}`))} links only to an account on your own server: write @name@their.server for anyone else.`;
    return null;
  }
  return null;
}
