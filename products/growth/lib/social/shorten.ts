import { and, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { pageDomains, posts, shortLinks } from "@/lib/db/schema";
import type { PostLink } from "@/lib/db/schema/social";
import type { Via } from "@/lib/outward/hold";
import { createShortLink, linkClicks, shortAddressOf } from "@/lib/pages/links";
import { getPost, type PostView } from "./posts";
import { POST_REFUSE } from "./words";

/**
 * The change bumps the post's version. The short link is live at once on a person's press, waiting for a person when
 * a tool asks while the hold is on. A post whose short link is not live does not go (`shortLinkStop`, in every
 * release path). Growth's own address answers for every code, whatever address the link is shown on.
 */

export const SHORTEN_REFUSE = {
  draft: "Only a draft's addresses are shortened: take it off the schedule first, or change it into a draft.",
  changed: "Someone changed this post a moment ago. Look at it again, then shorten the address.",
  none: "This post has no address to shorten: add a link, or an https address in its words.",
  notThere: "That address is not in this post.",
  already: "That address is already a short link.",
  notShort: "This post's link is not a short link.",
} as const;

export const shortAddress = (code: string): string => `${env().BASE_URL.replace(/\/+$/, "")}/go/${code}`;
export const shortWords = (code: string) => `go/${code}`;

const ADDRESS = /https:\/\/[^\s<>"')\]]+/g;
const shortPrefix = () => `${env().BASE_URL.replace(/\/+$/, "")}/go/`;

/** Removed addresses too, so a post written before an address went still reads as short. */
export async function shortPrefixes(dbx: DbOrTx): Promise<string[]> {
  const rows = await dbx.select({ host: pageDomains.host, serves: pageDomains.serves }).from(pageDomains);
  return [shortPrefix(), ...rows.map((d) => (d.serves === "links" ? `https://${d.host}/` : `https://${d.host}/go/`))];
}
const startsAny = (u: string, prefixes: readonly string[]) => prefixes.some((p) => u.toLowerCase().startsWith(p.toLowerCase()));

type Words = Pick<PostView, "text" | "versions" | "firstComment"> & { thread?: ReadonlyArray<{ text: string }> };
function wordsOf(p: Words): string[] {
  return [p.text, ...(p.thread ?? []).map((x) => x.text), ...Object.values(p.versions).map((v) => v?.text ?? ""), p.firstComment?.text ?? "", ...Object.values(p.firstComment?.versions ?? {}).map((v) => v?.text ?? "")];
}
/**
 * http too: a development Growth's own short address is http. Never ends in the punctuation of the sentence around
 * it.
 */
const ANY_ADDRESS = /https?:\/\/[^\s<>"')\]]*[^\s<>"')\].,;:!?]/g;
/** Whole addresses only: a longer address that starts with `from` is left as it is. */
const swap = (s: string, from: string, to: string) => s.replace(ANY_ADDRESS, (m) => (m === from ? to : m));
function swapped(p: Words, from: string, to: string) {
  return {
    text: swap(p.text, from, to),
    thread: (p.thread ?? []).map((x) => ({ text: swap(x.text, from, to) })),
    versions: Object.fromEntries(Object.entries(p.versions).map(([k, v]) => [k, { text: swap(v?.text ?? "", from, to) }])),
    firstComment: p.firstComment ? { text: swap(p.firstComment.text, from, to), ...(p.firstComment.versions ? { versions: Object.fromEntries(Object.entries(p.firstComment.versions).map(([k, v]) => [k, { text: swap(v?.text ?? "", from, to) }])) } : {}) } : null,
  };
}

const threadWith = (post: PostView, words: ReadonlyArray<{ text: string }>) => post.thread.map((x, i) => ({ text: words[i]!.text, media: x.media.map((m) => ({ image_id: m.imageId, alt: m.alt })) }));

export function longAddresses(p: Words, prefixes: readonly string[] = [shortPrefix()]): string[] {
  return [...new Set(wordsOf(p).flatMap((s) => s.match(ADDRESS) ?? []))].filter((u) => !startsAny(u, prefixes));
}

export async function shortenPostLink(db: Db, by: User, postId: string, input: { url?: unknown; version?: number }, via: Via): Promise<Refused | { post: PostView; short: { id: string; code: string; address: string; live: boolean } }> {
  const post = await getPost(db, by, postId);
  if (!post) return { error: POST_REFUSE.notFound };
  if (post.state !== "draft") return { error: SHORTEN_REFUSE.draft };
  if (input.version !== undefined && input.version !== post.version) return { error: SHORTEN_REFUSE.changed };
  const prefixes = await shortPrefixes(db);
  const url = typeof input.url === "string" && input.url.trim() ? input.url.trim() : (post.link?.url ?? "");
  if (!url) return { error: SHORTEN_REFUSE.none };
  if (startsAny(url, prefixes)) return { error: SHORTEN_REFUSE.already };
  const inLink = post.link?.url === url;
  if (!inLink && !wordsOf(post).some((s) => [...(s.match(ANY_ADDRESS) ?? [])].includes(url))) return { error: SHORTEN_REFUSE.notThere };
  const made = await createShortLink(db, by, { name: `Post: ${post.name}`.slice(0, 120), destination: url, note: `For the post "${post.name}".` }, via);
  if ("error" in made) return made;
  const [domain] = made.domainId ? await db.select({ host: pageDomains.host, serves: pageDomains.serves, removedAt: pageDomains.removedAt }).from(pageDomains).where(eq(pageDomains.id, made.domainId)).limit(1) : [];
  const address = shortAddressOf(made.code, domain ? { host: domain.host, serves: domain.serves, removed: domain.removedAt !== null } : null);
  const words = swapped(post, url, address);
  const link: PostLink | null = inLink && post.link ? { ...post.link, url: address, short: { id: made.id, code: made.code, to: url } } : post.link;
  const done = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(posts)
      .set({ ...words, thread: threadWith(post, words.thread), link, version: sql`${posts.version} + 1`, updatedBy: by.id, updatedAt: new Date() })
      .where(and(eq(posts.id, postId), eq(posts.state, "draft"), eq(posts.version, post.version)))
      .returning({ id: posts.id });
    if (!row) return null;
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.link_shortened", targetType: "post", targetId: postId, meta: { short_link: made.id } });
    return row;
  });
  if (!done) return { error: SHORTEN_REFUSE.changed };
  return { post: (await getPost(db, by, postId))!, short: { id: made.id, code: made.code, address, live: made.state === "live" } };
}

export async function unshortenPostLink(db: Db, by: User, postId: string, input: { version?: number }): Promise<Refused | { post: PostView }> {
  const post = await getPost(db, by, postId);
  if (!post) return { error: POST_REFUSE.notFound };
  if (post.state !== "draft") return { error: SHORTEN_REFUSE.draft };
  if (input.version !== undefined && input.version !== post.version) return { error: SHORTEN_REFUSE.changed };
  const short = post.link?.short;
  if (!short || !post.link) return { error: SHORTEN_REFUSE.notShort };
  // Whichever address the post carries it on (Growth's own, or one of the company's).
  let words = swapped(post, shortAddress(short.code), short.to);
  for (const prefix of await shortPrefixes(db)) words = swapped(words as Words, `${prefix}${short.code}`, short.to);
  const { short: _gone, ...rest } = post.link;
  const done = await db.update(posts).set({ ...words, thread: threadWith(post, words.thread), link: { ...rest, url: short.to }, version: sql`${posts.version} + 1`, updatedBy: by.id, updatedAt: new Date() }).where(and(eq(posts.id, postId), eq(posts.state, "draft"), eq(posts.version, post.version))).returning({ id: posts.id });
  if (!done.length) return { error: SHORTEN_REFUSE.changed };
  return { post: (await getPost(db, by, postId))! };
}

/** Every Growth short address in what it sends must name a live short link. Null when all do. */
export async function shortLinkStop(dbx: DbOrTx, p: Partial<Pick<PostView, "text" | "versions" | "firstComment" | "link">> & { thread?: ReadonlyArray<{ text: string }> }): Promise<string | null> {
  const all = [p.text ?? "", ...(p.thread ?? []).map((x) => x.text), ...Object.values(p.versions ?? {}).map((v) => v?.text ?? ""), p.firstComment?.text ?? "", ...Object.values(p.firstComment?.versions ?? {}).map((v) => v?.text ?? ""), p.link?.url ?? ""].join("\n");
  // On Growth's own address or any of the company's.
  const prefixes = (await shortPrefixes(dbx)).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const codes = [...new Set([...all.matchAll(new RegExp(`(?:${prefixes})([a-z0-9-]+)`, "gi"))].map((m) => m[1]!.toLowerCase()))];
  if (!codes.length) return null;
  const rows = await dbx.select({ code: shortLinks.code, state: shortLinks.state }).from(shortLinks).where(inArray(shortLinks.code, codes));
  const off = codes.find((c) => rows.find((r) => r.code === c)?.state !== "live");
  return off ? `The short link ${shortWords(off)} is not live yet: turn it on on Short links, or use the full address.` : null;
}

export async function postShortLink(dbx: DbOrTx, p: Pick<PostView, "link">): Promise<{ id: string; code: string; to: string; clicks: number } | null> {
  const s = p.link?.short;
  if (!s) return null;
  const clicks = (await linkClicks(dbx, [s.id], 30)).get(s.id) ?? 0;
  return { ...s, clicks };
}
