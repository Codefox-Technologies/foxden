import { eq } from "drizzle-orm";
import { mentions, readRules, type RuleGroup } from "@/lib/audience/rules/tree";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns, segments, topics } from "@/lib/db/schema";
import type { EmailCheck } from "@/lib/design/checks";
import type { EmailDocument } from "@/lib/design/document";
import { linksOf } from "@/lib/tracking/links";
import type { FrozenAsks } from "./ask-shapes";
import { askIdsOf, readAsks } from "./asks";
import { answerMarks, markUsed, type Mark } from "./marks";
import { listReviewSites } from "./reviews";
import { notAgreed, testimonialsById, testimonialUse, wordsKeyOf, wordsOf, type QuotedRow } from "./testimonials";
import { GATING_CONDITION_REFUSAL, GATING_MARK_REFUSAL, GATING_REFUSAL, TESTIMONIAL_LIMITS, WORDS_GATE } from "./words";

/** Advice: a test picks its winner by clicks, and answers are not clicks. */
export const SUBJECT_TEST_ADVICE = "A test of two subjects picks the winner by clicks; answers to the survey are not clicks and are not counted.";

export const asksCheck: EmailCheck = async (dbx: DbOrTx, input) => {
  const ids = askIdsOf(input.document);
  if (!ids.surveys.length && !ids.sites.length && !ids.programs.length) return { blocking: [], advice: [] };
  const { problems } = await readAsks(dbx, input.document);
  const advice: string[] = [];
  if (ids.surveys.length && input.kind === "campaign") {
    const [row] = await dbx.select({ test: campaigns.subjectTest }).from(campaigns).where(eq(campaigns.id, input.id)).limit(1);
    if (row?.test) advice.push(SUBJECT_TEST_ADVICE);
  }
  return { blocking: problems, advice };
};

export function isReviewAddress(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const path = url.pathname.toLowerCase();
  const on = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (host === "g.page") return true;
  if (host === "search.google.com" && path.startsWith("/local/writereview")) return true;
  if (on("trustpilot.com") && (path.startsWith("/evaluate/") || path.startsWith("/review/"))) return true;
  if (on("g2.com") && path.startsWith("/products/")) return true;
  return false;
}

/**
 * A review request block, or any link that leads to a review site the company lists or to a review page by its
 * address.
 */
export function isReviewAsk(document: EmailDocument, asks: FrozenAsks, siteUrls: readonly string[]): boolean {
  if (document.blocks.some((b) => b.type === "review" && b.siteIds.length > 0)) return true;
  const listed = siteUrls.map((u) => u.trim()).filter(Boolean);
  return linksOf(document, asks).some((l) => isReviewAddress(l.href) || listed.some((u) => l.href.startsWith(u)));
}

/**
 * A request for reviews may not go to people picked by their survey answers, for any site, the company's own page and
 * a frozen segment included. Google, Trustpilot and G2 forbid it, and consumer law in the UK, the EU and the US
 * treats it as misleading.
 */
export const gatingCheck: EmailCheck = async (dbx, input) => {
  const none = { blocking: [] as string[], advice: [] as string[] };
  const sites = await listReviewSites(dbx);
  const { asks } = await readAsks(dbx, input.document);
  if (!isReviewAsk(input.document, asks, sites.flatMap((s) => (s.url ? [s.url] : [])))) return none;
  const rules: RuleGroup[] = [...input.audience.rules];
  let name: string | null = null;
  // The topics that pick them count too.
  const topicIds: string[] = [...(input.audience.topics ?? [])];
  if (input.kind === "campaign") {
    const [c] = await dbx.select({ frozen: campaigns.frozen, audience: campaigns.audience, segmentId: campaigns.segmentId, topicId: campaigns.topicId }).from(campaigns).where(eq(campaigns.id, input.id)).limit(1);
    const topicId = c?.frozen ? c.frozen.topic.id : (c?.topicId ?? null);
    if (topicId) topicIds.push(topicId);
    const segmentId = c?.frozen ? (c.frozen.audience.kind === "segment" ? c.frozen.audience.id : null) : c?.audience === "segment" ? c.segmentId : null;
    if (segmentId) {
      const [row] = await dbx.select({ name: segments.name, rules: segments.rules }).from(segments).where(eq(segments.id, segmentId)).limit(1);
      const read = row ? readRules(row.rules) : null;
      if (read && !("error" in read)) rules.push(read.rules);
      name = row?.name ?? null;
    }
  }
  // An email survey's answers, or a longer survey's in Pampas.
  if (rules.some((r) => mentions(r, "survey") || mentions(r, "pampas_answer"))) return { blocking: [GATING_REFUSAL(name ?? (input.audience.words || "This audience"))], advice: [] };
  // An audience that uses a tag or a topic made from answers is chosen by answers too.
  const marks = await answerMarks(dbx);
  // A condition that reads survey answers would show the email's words by what people think of the company.
  const byAnswers = (input.conditions ?? []).find((c) => mentions(c.rules, "survey") || mentions(c.rules, "pampas_answer") || markUsed(c.rules, marks) !== null);
  if (byAnswers) return { blocking: [GATING_CONDITION_REFUSAL(byAnswers.name)], advice: [] };
  const topicMark = topicIds.find((id) => marks.topics.has(id));
  const mark: Mark | null = topicMark ? { kind: "topic", key: topicMark } : rules.map((r) => markUsed(r, marks)).find((m) => m !== null) ?? null;
  if (!mark) return none;
  const what = mark.kind === "tag" ? `the tag "${mark.key}"` : `the topic ${(await dbx.select({ name: topics.name }).from(topics).where(eq(topics.id, mark.key)).limit(1))[0]?.name ?? mark.key}`;
  return { blocking: [GATING_MARK_REFUSAL(what)], advice: [] };
};

type Inline = { type: string; text?: string; attrs?: { fallback?: string } };
const inlineWords = (nodes: ReadonlyArray<Inline>): string => nodes.map((n) => (n.type === "text" ? (n.text ?? "") : n.type === "mergeField" ? (n.attrs?.fallback ?? "") : " ")).join("");
const richWords = (nodes: ReadonlyArray<{ type: string; content?: unknown[] }>): string =>
  nodes.map((n) => (n.type === "paragraph" ? inlineWords((n.content ?? []) as Inline[]) : richWords(((n.content ?? []) as Array<{ content?: unknown[] }>).flatMap((item) => (item.content ?? []) as Array<{ type: string; content?: unknown[] }>)))).join("\n");

function blockWords(document: EmailDocument): Array<{ where: string; words: string[] }> {
  const out: Array<{ where: string; words: string[] }> = [];
  document.blocks.forEach((b, i) => {
    const where = `The ${b.type === "quote" ? "quote" : "block"} (block ${i + 1})`;
    const children = b.type === "columns" ? [...b.columns[0].blocks, ...b.columns[1].blocks] : [b];
    for (const c of children) {
      const text =
        c.type === "text"
          ? richWords(c.content.content as never)
          : c.type === "heading" || c.type === "quote"
            ? inlineWords(c.content as never) + (c.type === "quote" ? `\n${c.attribution}` : "")
            : c.type === "button"
              ? c.label
              :
                c.type === "html"
                ? c.text
                : "";
      if (text.trim()) out.push({ where, words: wordsOf(text) });
    }
  });
  return out;
}

/** One text per block, so no six words join across two. */
export function emailTexts(document: EmailDocument, subject: string): string[] {
  return [...blockWords(document).map((b) => b.words.join(" ")), subject, document.settings?.preheader ?? ""];
}

/** Six or more words long; a shorter one whole. */
export function holdsWordsOf(hay: readonly string[], needleKey: string): boolean {
  const needle = needleKey.split(" ").filter(Boolean);
  if (needle.length < 3) return false;
  const run = Math.min(TESTIMONIAL_LIMITS.sixWords, needle.length);
  const grams = new Set<string>();
  for (let i = 0; i + run <= hay.length; i++) grams.add(hay.slice(i, i + run).join(" "));
  for (let i = 0; i + run <= needle.length; i++) if (grams.has(needle.slice(i, i + run).join(" "))) return true;
  return false;
}

/** Pages and posts run it before they go, as an email's check does. */
export async function notAgreedIn(dbx: DbOrTx, texts: readonly string[]): Promise<Array<{ who: string; archived: boolean }>> {
  const loose = await notAgreed(dbx);
  if (!loose.length) return [];
  const hay = texts.flatMap((t) => [...wordsOf(t), "\u0000"]);
  return loose.filter((t) => holdsWordsOf(hay, t.wordsKey)).map((t) => ({ who: t.shownAs || t.authorName || "a customer", archived: t.archived }));
}

const gateWords = (why: "gone" | "waiting" | "withdrawn" | "archived", where: string, who: string): string =>
  why === "gone" ? WORDS_GATE.gone(where) : why === "withdrawn" ? WORDS_GATE.withdrawn(where, who) : why === "archived" ? WORDS_GATE.archived(where, who) : WORDS_GATE.notAgreed(where, who);

/** The page's quote block and the email's are judged alike. */
export function quoteRefusal(t: QuotedRow | null, quote: { where: string; words: string; attribution: string }): string | null {
  const who = t ? t.shownAs || t.authorName || "a customer" : "a customer";
  const use = testimonialUse(t);
  if (!use.ok) return gateWords(use.why, quote.where, who);
  if (wordsKeyOf(quote.words) !== t!.wordsKey) return WORDS_GATE.changed(quote.where);
  const named = wordsKeyOf(quote.attribution);
  if (named && named !== wordsKeyOf(use.attribution) && named !== wordsKeyOf(t!.shownAs)) return WORDS_GATE.attribution(quote.where, use.attribution);
  return null;
}

/**
 * A quote goes only while its testimonial is agreed, in the words agreed, naming the customer as they chose (a
 * customer who chose "No name" is never named). Words of a testimonial not agreed, six or more in a row anywhere in
 * the email, stop it too.
 */
export const customerWordsCheck: EmailCheck = async (dbx, input) => {
  const blocking: string[] = [];
  const quoted = input.document.blocks.flatMap((b, i) => (b.type === "quote" && b.testimonialId ? [{ b, where: `The quote (block ${i + 1})` }] : []));
  const byId = await testimonialsById(dbx, [...new Set(quoted.map((q) => q.b.testimonialId!))]);
  for (const { b, where } of quoted) {
    const t = byId.get(b.testimonialId!) ?? null;
    const who = t ? t.shownAs || t.authorName || "a customer" : "a customer";
    const use = testimonialUse(t);
    if (!use.ok) {
      blocking.push(gateWords(use.why, where, who));
      continue;
    }
    if (wordsKeyOf(inlineWords(b.content as never)) !== t!.wordsKey) blocking.push(WORDS_GATE.changed(where));
    const named = wordsKeyOf(b.attribution);
    if (named && named !== wordsKeyOf(use.attribution) && named !== wordsKeyOf(t!.shownAs)) blocking.push(WORDS_GATE.attribution(where, use.attribution));
  }
  const loose = await notAgreed(dbx);
  if (loose.length) {
    // A withdrawn quote there goes as surely as in a block.
    const lines = [input.subject, input.document.settings?.preheader ?? ""].map((l) => ({ words: wordsOf(l) }));
    const hay = [...blockWords(input.document), ...lines].flatMap((x) => [...x.words, "\u0000"]);
    for (const t of loose) {
      if (!holdsWordsOf(hay, t.wordsKey)) continue;
      const who = t.shownAs || t.authorName || "a customer";
      blocking.push(t.archived ? WORDS_GATE.looseArchived("email", who) : WORDS_GATE.loose(who));
    }
  }
  return { blocking: [...new Set(blocking)], advice: [] };
};
