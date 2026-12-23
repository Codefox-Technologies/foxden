import { eq } from "drizzle-orm";
import { listeningSources } from "@/lib/db/schema";
import { SocialError } from "@/lib/social/errors";
import { termText } from "../match";
import { REVIEW_PACE, REVIEW_SETUP, SOCIAL_OPTIONS, SOCIAL_PACE, SOCIAL_SETUP } from "./data-options";
import { readReviews, searchNetwork } from "./data-providers";
import { dataAccess, type DataSource } from "./data-settings";
import { defineSource, type ReadCtx, type ReadResult, type TermQuery } from "./types";
import { failedCursor } from "./window";

async function credentials(ctx: ReadCtx, id: DataSource) {
  const [row] = await ctx.db.select({ box: listeningSources.credentialBox, isOn: listeningSources.isOn })
    .from(listeningSources).where(eq(listeningSources.id, id));
  return row?.isOn ? row.box : null;
}

async function read(id: DataSource, ctx: ReadCtx, terms: readonly TermQuery[]): Promise<ReadResult> {
  const failed = { asked: 0, failed: 0, last: null as string | null };
  const out: ReadResult = { candidates: [], cursors: {}, failed, warnOnPartialFailure: true };
  if (!terms.length) return out;
  const box = await credentials(ctx, id);
  const access = dataAccess(id, box);
  if (!access || !box) return out;
  // A listing is fetched once for the whole watch list. Never send a watch term to a review endpoint.
  const listings = "listings" in access;
  const size = listings ? access.listings.length : access.networks.length;
  const reviewKey = "host:reviews";
  for (const q of listings ? terms.slice(0, 1) : terms) {
    const key = listings ? reviewKey : q.key;
    const cursor = listings ? ctx.cursors[reviewKey] : q.cursor;
    const start = typeof cursor?.nextIndex === "number" ? cursor.nextIndex % size : 0;
    for (let i = 0; i < size; i++) {
      // Changing provider or withdrawing consent stops this batch before its next billable call.
      if ((failed.asked && await credentials(ctx, id) !== box) || !ctx.call()) return out;
      const index = (start + i) % size;
      const next = { nextIndex: (index + 1) % size };
      failed.asked++;
      try {
        if (listings) {
          const listing = access.listings[index]!;
          out.candidates.push(...await readReviews(access, listing.site, listing.id, ctx.now));
        } else {
          out.candidates.push(...await searchNetwork(access, access.networks[index]!, termText(q.term), ctx.now));
        }
        out.cursors[key] = { ...out.cursors[key], ...next };
      } catch (error) {
        if (!(error instanceof SocialError) || error.kind === "auth" || error.kind === "forbidden") throw error;
        if (error.kind === "rate_limited") return { ...out, waitUntil: error.retryAfter };
        failed.failed++;
        failed.last = "Some searches or listings could not be read. " + error.detail;
        out.cursors[key] = failedCursor(next, error, ctx.now);
      }
    }
  }
  return out;
}

const common = {
  terms: { url: SOCIAL_OPTIONS.socialcrawl.terms, read: "2026-12-21" },
  needs: "setup", showMissingWhenOff: true, editor: "key",
  searches: ["word", "phrase", "domain", "hashtag", "handle"],
  searchesBack: false, coverage: "link", linksOnly: true, sendsToAi: false,
} as const;

export const socialSearch = defineSource({
  ...common, id: "social_search", label: "Social search",
  covers: "Recent public Reddit posts and comments, LinkedIn posts, X posts and TikTok videos through a commercial data provider. " + SOCIAL_PACE,
  cannot: "Only the first page of dated results from the last day. Private posts and complete coverage are unavailable. Only links and matches are kept.",
  everyMinutes: 60, callsPerRun: 12, callsPerDay: 120,
  setupProblem: (_, row) => dataAccess("social_search", row.credentialBox) ? null : SOCIAL_SETUP,
  read: (ctx, terms) => read("social_search", ctx, terms),
});

export const externalReviews = defineSource({
  ...common, id: "external_reviews", label: "External reviews",
  covers: "Reviews of selected businesses and apps on Google, Trustpilot, G2, Google Play and the App Store through SocialCrawl. " + REVIEW_PACE,
  cannot: "Only the newest page of reviews from the last seven days. Only links and matches are kept. Some links open the listing.",
  everyMinutes: 360, callsPerRun: 10, callsPerDay: 40,
  setupProblem: (_, row) => dataAccess("external_reviews", row.credentialBox) ? null : REVIEW_SETUP,
  read: (ctx, terms) => read("external_reviews", ctx, terms),
});
