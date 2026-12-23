import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, pageVersions } from "@/lib/db/schema";
import { notAgreedIn, quoteRefusal } from "@/lib/feedback/check";
import { testimonialsById, testimonialUse } from "@/lib/feedback/testimonials";
import { WORDS_GATE } from "@/lib/feedback/words";
import { pageTexts, plainWords, type PageDocument } from "./document";

/**
 * A page does not go live while a quote names a testimonial that is not agreed, or its words or name differ from the
 * ones agreed, or while the words of a testimonial not agreed run six or more in a row anywhere on it. A live version
 * never changes, so a quote whose customer withdraws is hidden when the page is drawn, from that moment on.
 */

// A personalised block's slots hold quotes too: each goes by its agreement like any other.
const quotesOf = (doc: PageDocument) =>
  doc.blocks.flatMap((b, i) => {
    if (b.type === "quote" && b.testimonialId) return [{ b, where: `The quote (block ${i + 1})` }];
    if (b.type !== "personalise") return [];
    return [...b.yes, ...b.no].flatMap((c) => (c.type === "quote" && c.testimonialId ? [{ b: c, where: `The quote in the personalised block (block ${i + 1})` }] : []));
  });
const wallsOf = (doc: PageDocument) => doc.blocks.flatMap((b, i) => (b.type === "testimonials" ? b.testimonialIds.map((id) => ({ id, block: b.id, where: `The testimonial wall (block ${i + 1})` })) : []));
export const testimonialIdsOf = (doc: PageDocument): string[] => [...new Set([...quotesOf(doc).map((q) => q.b.testimonialId!), ...wallsOf(doc).map((w) => w.id)])];

/** What stops this page going live for a customer's words, in a sentence, or null. */
export async function pageWordsStop(dbx: DbOrTx, doc: PageDocument): Promise<string | null> {
  const quoted = quotesOf(doc);
  const byId = await testimonialsById(dbx, testimonialIdsOf(doc));
  for (const { b, where } of quoted) {
    const refusal = quoteRefusal(byId.get(b.testimonialId!) ?? null, { where, words: plainWords(b.content), attribution: b.attribution });
    if (refusal) return refusal;
  }
  for (const w of wallsOf(doc)) {
    const t = byId.get(w.id) ?? null;
    const refusal = quoteRefusal(t, { where: w.where, words: t?.text ?? "", attribution: "" });
    if (refusal) return refusal;
  }
  const [hit] = await notAgreedIn(dbx, pageTexts(doc));
  return hit ? (hit.archived ? WORDS_GATE.looseArchived("page", hit.who) : WORDS_GATE.loosePage(hit.who)) : null;
}

export async function shownDocument(dbx: DbOrTx, doc: PageDocument): Promise<PageDocument> {
  const ids = testimonialIdsOf(doc);
  if (!ids.length && !doc.blocks.some((b) => b.type === "testimonials")) return doc;
  const byId = await testimonialsById(dbx, ids);
  const usable = (id: string) => testimonialUse(byId.get(id) ?? null).ok;
  const blocks = doc.blocks.flatMap((b): PageDocument["blocks"] => {
    if (b.type === "quote" && b.testimonialId && !usable(b.testimonialId)) return [];
    if (b.type === "personalise") {
      const keep = (c: (typeof b.yes)[number]) => !(c.type === "quote" && c.testimonialId && !usable(c.testimonialId));
      const yes = b.yes.filter(keep);
      const no = b.no.filter(keep);
      return [yes.length === b.yes.length && no.length === b.no.length ? b : { ...b, yes, no }];
    }
    if (b.type !== "testimonials") return [b];
    const kept = b.testimonialIds.filter(usable);
    return kept.length ? [kept.length === b.testimonialIds.length ? b : { ...b, testimonialIds: kept }] : [];
  });
  return blocks.length === doc.blocks.length && blocks.every((b, i) => b === doc.blocks[i]) ? doc : { ...doc, blocks };
}

/**
 * Those that quote the testimonial (hidden from now on) and those that hold its words otherwise (`holds`), which
 * still show them until a person changes the page.
 */
export async function livePagesReach(dbx: DbOrTx, testimonialId: string, holds: (texts: string[]) => boolean): Promise<{ hidden: string[]; holding: string[] }> {
  const live = await dbx
    .select({ name: pages.name, document: pageVersions.document })
    .from(pages)
    .innerJoin(pageVersions, eq(pageVersions.id, pages.liveVersionId))
    .where(and(isNull(pages.archivedAt), isNotNull(pages.liveVersionId)));
  const out = { hidden: [] as string[], holding: [] as string[] };
  for (const p of live) {
    const doc = p.document as PageDocument;
    if (testimonialIdsOf(doc).includes(testimonialId)) out.hidden.push(p.name);
    else if (holds(pageTexts(doc))) out.holding.push(p.name);
  }
  return out;
}
