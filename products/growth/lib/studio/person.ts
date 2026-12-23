import { sql, type SQL } from "drizzle-orm";
import { byContacts, byMailbox, countOf, personOf } from "@/lib/compliance/people/kit";
import type { PersonSubject } from "@/lib/compliance/types";
import type { DbOrTx } from "@/lib/db/client";
import { holdsWordsOf } from "@/lib/feedback/check";
import { wordsOf } from "@/lib/feedback/testimonials";
import { TESTIMONIAL_LIMITS } from "@/lib/feedback/words";
import { postTexts } from "@/lib/social/release";
import { signaturesOf } from "@/lib/social/signatures";

const theirQuotes = (s: PersonSubject): SQL => sql`(SELECT t.id FROM testimonials t WHERE ${byContacts(sql`t.contact_id`, s)} OR (t.speaker_email IS NOT NULL AND ${byMailbox(sql`t.speaker_email`, s)}))`;

/**
 * One of each `run` words in a row, taking the offset whose shortest word is longest: a trigram index cannot narrow
 * by a word under three letters. Empty when the quote is too short to be held at all.
 */
export function pivotWords(key: string): string[] {
  const words = key.split(" ").filter(Boolean);
  if (words.length < 3) return [];
  const run = Math.min(TESTIMONIAL_LIMITS.sixWords, words.length);
  let best: string[] = [];
  let bestShortest = -1;
  for (let at = 0; at < run; at++) {
    const picked = words.filter((_, i) => i % run === at);
    const shortest = Math.min(...picked.map((w) => w.length));
    if (shortest > bestShortest) [best, bestShortest] = [picked, shortest];
  }
  return [...new Set(best)];
}

/** Read through the posts' words index, never every published post; an account's signature counts too. */
export function quotingPostsSql(keys: readonly string[]): SQL {
  const pivots = [...new Set(keys.flatMap(pivotWords))];
  const holds = (words: SQL) => (pivots.length ? sql.join(pivots.map((w) => sql`${words} LIKE ${`%${w}%`}`), sql` OR `) : sql`false`);
  // Narrowed first, on their own, so the plan starts from the words index and not from every published target.
  return sql`
    WITH holding AS MATERIALIZED (
      SELECT p.id FROM posts p WHERE ${holds(sql`growth_post_words(p.text, p.versions, p.first_comment)`)}
      UNION
      SELECT p.id FROM posts p WHERE p.thread <> '[]'::jsonb AND (${holds(sql`growth_post_words(p.thread::text, '{}'::jsonb)`)})
      UNION
      SELECT pt.post_id FROM post_snippets s JOIN post_targets pt ON pt.account_id = s.account_id AND pt.state = 'published'
      WHERE s.kind = 'signature' AND (${holds(sql`growth_post_words(s.words, '{}'::jsonb)`)})
    )
    SELECT p.name, p.text, p.thread, p.versions, p.first_comment, p.signature_off, array_agg(DISTINCT pt.network) AS networks,
      array_agg(DISTINCT pt.account_id) AS accounts, bool_or(pt.route = 'service') AS service
    FROM holding h JOIN posts p ON p.id = h.id JOIN post_targets pt ON pt.post_id = p.id AND pt.state = 'published'
    GROUP BY p.id ORDER BY p.name`;
}

/** The network keeps the post, and a posting service that published it keeps its own copy. */
async function publishedQuoting(dbx: DbOrTx, s: PersonSubject): Promise<string[]> {
  const quotes = (await dbx.execute(sql`SELECT t.words_key AS key FROM testimonials t WHERE t.id IN ${theirQuotes(s)} AND t.words_key <> ''`)) as unknown as Array<{ key: string }>;
  if (!quotes.some((q) => pivotWords(q.key).length)) return [];
  const published = (await dbx.execute(quotingPostsSql(quotes.map((q) => q.key)))) as unknown as Array<{
    name: string;
    text: string;
    thread: Array<{ text: string }>;
    versions: Record<string, { text?: string } | null>;
    first_comment: { text: string; versions?: Record<string, { text: string }> } | null;
    signature_off: string[];
    networks: string[];
    accounts: string[];
    service: boolean;
  }>;
  const signatures = await signaturesOf(dbx, [...new Set(published.flatMap((p) => p.accounts))]);
  return published
    .filter((p) => {
      const worded = { text: p.text, thread: p.thread, versions: p.versions, firstComment: p.first_comment, signatureOff: p.signature_off, accounts: p.accounts.map((id) => ({ id })), signatures: Object.fromEntries(signatures) };
      const hay = postTexts(worded as never).flatMap((x) => [...wordsOf(x), "\u0000"]);
      return quotes.some((q) => holdsWordsOf(hay, q.key));
    })
    .map((p) => `"${p.name}" was published with their words on ${p.networks.join(", ")}${p.service ? ", through the posting service, which keeps its own copy" : ""}: delete it there.`);
}

/** What left: the signed agreement, which the signature service keeps. */
export const studioPerson = personOf(
  "Drafts that quote them, and agreements to be quoted",
  [
    {
      kind: "studio_draft",
      from: (s) => sql`FROM studio_drafts d WHERE d.testimonial_ids && ARRAY(${theirQuotes(s)})::text[]`,
      at: sql`d.created_at`,
      select: sql`d.name AS draft, d.kind AS draft_kind, d.state`,
      order: sql`d.id`,
    },
    {
      kind: "release",
      from: (s) => sql`FROM testimonial_releases r WHERE r.testimonial_id IN ${theirQuotes(s)} OR (r.signer_email IS NOT NULL AND ${byMailbox(sql`r.signer_email`, s)})`,
      at: sql`r.sent_at`,
      select: sql`r.signer_name, r.state, r.finished_at, r.shown_as`,
      order: sql`r.id`,
    },
  ],
  {
    async outside(dbx, s) {
      const n = await countOf(dbx, sql`FROM testimonial_releases r WHERE (r.testimonial_id IN ${theirQuotes(s)} OR (r.signer_email IS NOT NULL AND ${byMailbox(sql`r.signer_email`, s)})) AND r.corsac_document_id IS NOT NULL`);
      return [...(n ? ["Agreements to be quoted are voided on erase; a signed document is the signature service's own record."] : []), ...(await publishedQuoting(dbx, s))];
    },
  },
);
