import { and } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { DbOrTx } from "@/lib/db/client";
import { testimonials } from "@/lib/db/schema";
import { notAgreed, testimonialsById, testimonialUse, type TestimonialRow } from "@/lib/feedback/testimonials";
import { WORDS_REFUSE } from "./words";
import { renderTarget, type AccountForRender } from "@/lib/social/render";
import { GUARD_WORDS, NETWORK_LABEL, postForRender } from "./guard";

/**
 * Only a testimonial `testimonialUse` says may be used is quoted, as a block the studio places itself: the model
 * never writes a customer's words.
 */

export const QUOTES_PER_DRAFT = 3;

/** The first that may not be quoted now refuses the draft. */
export async function agreedQuotes(dbx: DbOrTx, ids: readonly string[]): Promise<Refused | TestimonialRow[]> {
  const unique = [...new Set(ids)];
  if (unique.length > QUOTES_PER_DRAFT) return { error: WORDS_REFUSE.tooMany };
  const byId = await testimonialsById(dbx, unique);
  const rows: TestimonialRow[] = [];
  for (const id of unique) {
    const t = byId.get(id) ?? null;
    const use = testimonialUse(t);
    if (!use.ok) return { error: use.why === "gone" ? WORDS_REFUSE.quoteGone : use.why === "withdrawn" ? WORDS_REFUSE.quoteWithdrawn(whose(t!)) : use.why === "archived" ? WORDS_REFUSE.quoteArchived(whose(t!)) : WORDS_REFUSE.quoteWaiting(whose(t!)) };
    rows.push(t!);
  }
  return rows;
}

const whose = (t: TestimonialRow) => t.shownAs || t.authorName || "A customer";

/**
 * The words of every testimonial that may not be quoted now, and whose: the drafter's screen takes out any six-word
 * run of them the model writes.
 */
export async function notAgreedWords(dbx: DbOrTx): Promise<Array<{ text: string; who: string }>> {
  return (await notAgreed(dbx)).map((t) => ({ text: t.text, who: t.shownAs || t.authorName || "a customer" }));
}

/** Placed by code: the model never writes them. Left out of a version it does not fit, noted. */
export function placeInPost(
  post: { text: string; versions: Partial<Record<string, string>>; link: string | null },
  quote: { words: string; attribution: string },
  accounts: readonly AccountForRender[],
): { text: string; versions: Partial<Record<string, string>>; notes: string[] } {
  const line = `“${quote.words}” ${quote.attribution}`.trim();
  const add = (t: string) => `${t.trim()}\n\n${line}`;
  const fits = (draft: { text: string; versions: Partial<Record<string, string>> }, a: AccountForRender) => {
    const r = renderTarget(postForRender({ text: draft.text, versions: draft.versions as never, link: post.link }), a);
    return r.length.used <= r.length.max;
  };
  const notes: string[] = [];
  const versions: Partial<Record<string, string>> = { ...post.versions };
  const text = add(post.text);
  for (const a of accounts) {
    const own = versions[a.network];
    if (own !== undefined) {
      const next = { text, versions: { ...versions, [a.network]: add(own) } };
      if (fits(next, a)) versions[a.network] = add(own);
      else notes.push(GUARD_WORDS.quoteLeftOut(NETWORK_LABEL[a.network]));
    } else if (!fits({ text, versions }, a)) {
      if (fits({ text: post.text, versions: { ...versions, [a.network]: post.text } }, a)) versions[a.network] = post.text;
      notes.push(GUARD_WORDS.quoteLeftOut(NETWORK_LABEL[a.network]));
    }
  }
  return { text, versions, notes: [...new Set(notes)] };
}
