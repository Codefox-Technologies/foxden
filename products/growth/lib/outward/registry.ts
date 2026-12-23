import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { campaignSource } from "./sources/campaign";
import { formSource } from "./sources/form";
import { journeySource } from "./sources/journey";
import { pageSource } from "./sources/page";
import { postSource } from "./sources/post";
import { shortLinkSource } from "./sources/short-link";
import { blogPostSource } from "./sources/blog-post";
import { guideSource } from "./sources/guide";
import { siteSource } from "./sources/site";
import { replySource } from "./sources/reply";
import { adAudienceSource } from "./sources/ad-audience";
import { adConversionSource } from "./sources/ad-conversion";
import { siteTrackingSource } from "./sources/site-tracking";
import { archiveEntrySource } from "./sources/archive-entry";
import { resultsShareSource } from "./sources/results-share";
import { resultsReportSource } from "./sources/results-report";
import { scoreRulesSource } from "./sources/score-rules";
import { sequenceSource } from "./sources/sequence";
import { outreachReplySource } from "./sources/outreach-reply";
import { personEraseSource } from "./sources/person-erase";
import type { OutwardKind, OutwardSource, WaitingCount, WaitingItem } from "./types";

/**
 * Every kind that goes out, once, in the order asks are listed: a mail and a publish are weighed first, and the erase
 * of a person's data asks last (it sends nothing).
 */
export const OUTWARD_SOURCES: readonly OutwardSource[] = [
  campaignSource,
  formSource,
  journeySource,
  pageSource,
  shortLinkSource,
  postSource,
  blogPostSource,
  guideSource,
  siteSource,
  replySource,
  adAudienceSource,
  adConversionSource,
  siteTrackingSource,
  archiveEntrySource,
  resultsShareSource,
  resultsReportSource,
  scoreRulesSource,
  sequenceSource,
  outreachReplySource,
  personEraseSource,
];

/**
 * Everything waiting for a person (or of one kind), kind by kind in the order above, then oldest ask first within a
 * kind.
 */
export async function waitingForPeople(dbx: DbOrTx, viewer: User, kind?: OutwardKind): Promise<WaitingItem[]> {
  const sources = kind ? OUTWARD_SOURCES.filter((s) => s.kind === kind) : OUTWARD_SOURCES;
  const rank = (k: OutwardKind) => OUTWARD_SOURCES.findIndex((s) => s.kind === k);
  const items = (await Promise.all(sources.map((s) => s.waiting(dbx, viewer)))).flat();
  return items.sort((a, b) => rank(a.kind) - rank(b.kind) || a.askedAt.getTime() - b.askedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * How many asks wait, and how many this viewer decides: the rail's figure on every signed-in page, read without
 * building a single ask. Null when any source cannot be read, so the page it sits on is not broken by it.
 */
export async function waitingCounts(dbx: DbOrTx, viewer: User): Promise<WaitingCount | null> {
  try {
    const parts = await Promise.all(
      OUTWARD_SOURCES.map(async (s): Promise<WaitingCount> => {
        if (s.counts) return s.counts(dbx, viewer);
        const items = await s.waiting(dbx, viewer);
        // A line due by hand is nobody's ask to release: Home counts it apart, so the rail leaves it out too.
        return { waiting: items.length, decide: items.filter((i) => i.decide && !i.byHand).length };
      }),
    );
    return parts.reduce((all, part) => ({ waiting: all.waiting + part.waiting, decide: all.decide + part.decide }), { waiting: 0, decide: 0 });
  } catch {
    return null;
  }
}
