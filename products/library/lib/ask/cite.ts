/**
 * Checking an answer against what it was sent (design §13.2). The model answers claims, each naming
 * passages by number and quoting the words that support it. Every quote is looked for in its passage:
 *
 * - found whole (ignoring how whitespace runs, which a model reflows), it stands, as the passage's own characters,
 *   so the cited page finds it again with `findAnchor` (lib/comments/quote.ts);
 * - a forged quote (not in the passage), a partial one (only some of it there, or two pieces joined), one naming a
 *   passage that was not sent, or one too short to say anything, fails;
 * - a claim with any failing quote, or with none, is dropped. What remains is the answer; when nothing does, the
 *   answer is "Nothing you can open answers this".
 *
 * The reply is read with a schema of its own, so a reply that is not the shape asked for is no answer at all.
 */
import { z } from "zod/v3";
import type { LinkEnd } from "@/lib/links/queries";
import type { Passage } from "./context";

/** The fewest characters a quote must hold to support anything. */
export const MIN_QUOTE_CHARS = 3;
/** The most claims one answer keeps, and the most characters of each. */
export const MAX_CLAIMS = 20;
const MAX_CLAIM_CHARS = 2000;
/** The most of a quote a citation's address carries: the cited page highlights from it. */
const HREF_QUOTE_CHARS = 500;

const replySchema = z.object({
  claims: z.array(z.object({ text: z.string(), citations: z.array(z.object({ passage: z.number().int(), quote: z.string() })) })),
});

export type RawClaim = z.infer<typeof replySchema>["claims"][number];

/** The model's reply as claims, or null when it is not the shape asked for. */
export function readClaims(reply: string): RawClaim[] | null {
  try {
    const parsed = replySchema.safeParse(JSON.parse(reply));
    return parsed.success ? parsed.data.claims : null;
  } catch {
    return null;
  }
}

/**
 * `quote` in `text` as `text`'s own characters, whitespace runs read as one space either side, or null when it is not
 * there whole.
 */
export function locate(text: string, quote: string): string | null {
  const wanted = quote.trim().replace(/\s+/g, " ");
  if (wanted.replace(/\s/g, "").length < MIN_QUOTE_CHARS) return null;
  // The text with each whitespace run as one space, and where each of its characters came from.
  let flat = "";
  const from: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i]!)) {
      if (flat.endsWith(" ")) continue;
      flat += " ";
    } else flat += text[i]!;
    from.push(i);
  }
  const at = flat.indexOf(wanted);
  if (at === -1) return null;
  return text.slice(from[at]!, from[at + wanted.length - 1]! + 1);
}

export interface Citation {
  /** The passage's number in the answer. */
  n: number;
  page: LinkEnd;
  versionId: string;
  version: number;
  /** The passage's own characters. */
  quote: string;
  /** The page at that version, the quote highlighted (a doc), or the file at that version. */
  href: string;
  /** The page began as an answer saved from Ask (lib/ask/saved.ts): the reader is told it was written by AI. */
  savedFromAsk: boolean;
}

export interface Claim {
  text: string;
  citations: Citation[];
}

/** Where a citation opens: a doc's version with the quote highlighted (app/(app)/p/[id]/cited), else the page at that version. */
export function citationHref(page: { id: string; kind: LinkEnd["kind"] }, version: number, quote: string): string {
  if (page.kind !== "doc") return `/p/${page.id}?v=${version}`;
  return `/p/${page.id}/cited?${new URLSearchParams({ v: String(version), quote: quote.slice(0, HREF_QUOTE_CHARS) })}`;
}

/** The claims that hold up against the passages sent, each quote as the passage has it. */
export function checkClaims(raw: RawClaim[], passages: Passage[]): Claim[] {
  const byNumber = new Map(passages.map((p) => [p.n, p]));
  const kept: Claim[] = [];
  for (const claim of raw) {
    const text = claim.text.trim().slice(0, MAX_CLAIM_CHARS);
    if (!text || !claim.citations.length) continue;
    const citations: Citation[] = [];
    for (const c of claim.citations) {
      const passage = byNumber.get(c.passage);
      const quote = passage ? locate(passage.text, c.quote) : null;
      if (!passage || !quote) break;
      citations.push({
        n: passage.n,
        page: passage.page,
        versionId: passage.versionId,
        version: passage.version,
        quote,
        href: citationHref(passage.page, passage.version, quote),
        savedFromAsk: passage.savedFromAsk === true,
      });
    }
    if (citations.length === claim.citations.length) kept.push({ text, citations });
    if (kept.length === MAX_CLAIMS) break;
  }
  return kept;
}
