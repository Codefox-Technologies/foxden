import { inArray, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { DbOrTx } from "@/lib/db/client";
import { referralPrograms, reviewSites, surveys } from "@/lib/db/schema";
import type { EmailDocument } from "@/lib/design/document";
import type { AskUrls, FrozenAsks } from "./ask-shapes";
import { answerUrl, referralInviteUrl, referralUrl, testimonialUrl } from "./tokens";
import { EMAIL_KIND_REFUSAL, isScoreKind } from "./words";

/**
 * Frozen onto a campaign when its send starts, so each reader's copy draws what was approved. Nothing is queried for
 * a reader on the send path.
 */

export function askIdsOf(document: Pick<EmailDocument, "blocks">): { surveys: string[]; sites: string[]; programs: string[] } {
  const out = { surveys: new Set<string>(), sites: new Set<string>(), programs: new Set<string>() };
  for (const b of document.blocks) {
    if (b.type === "survey" && b.surveyId) out.surveys.add(b.surveyId);
    if (b.type === "review") for (const id of b.siteIds) out.sites.add(id);
    if (b.type === "referral" && b.programId) out.programs.add(b.programId);
  }
  return { surveys: [...out.surveys], sites: [...out.sites], programs: [...out.programs] };
}

type SurveyRow = typeof surveys.$inferSelect;
/** An email asks only a score. */
type ScoreSurvey = SurveyRow & { kind: "recommend" | "rating" };
const asksInEmail = (s: SurveyRow): s is ScoreSurvey => isScoreKind(s.kind);
const surveyAsk = (s: ScoreSurvey) => ({ kind: s.kind, question: s.question, lowLabel: s.lowLabel, highLabel: s.highLabel, scaleMin: s.scaleMin, scaleMax: s.scaleMax });
const siteAsk = (s: typeof reviewSites.$inferSelect) => ({ name: s.name, kind: s.kind, url: s.kind === "own_page" ? null : s.url, buttonLabel: s.buttonLabel });
const programAsk = (p: typeof referralPrograms.$inferSelect) => ({ name: p.name, ...(p.shareOnly ? {} : { invite: true }) });

export async function liveAsks(dbx: DbOrTx): Promise<FrozenAsks> {
  const rows = await dbx.select().from(surveys).where(isNull(surveys.archivedAt));
  const sites = await dbx.select().from(reviewSites).where(isNull(reviewSites.removedAt));
  const programs = await dbx.select().from(referralPrograms).where(isNull(referralPrograms.closedAt));
  return { surveys: Object.fromEntries(rows.filter(asksInEmail).map((s) => [s.id, surveyAsk(s)])), sites: Object.fromEntries(sites.map((s) => [s.id, siteAsk(s)])), programs: Object.fromEntries(programs.map((p) => [p.id, programAsk(p)])) };
}

export async function readAsks(dbx: DbOrTx, document: Pick<EmailDocument, "blocks">): Promise<{ asks: FrozenAsks; problems: string[] }> {
  const ids = askIdsOf(document);
  const asks: FrozenAsks = { surveys: {}, sites: {}, programs: {} };
  const problems: string[] = [];
  if (ids.surveys.length) {
    const rows = await dbx.select().from(surveys).where(inArray(surveys.id, ids.surveys));
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of ids.surveys) {
      const s = byId.get(id);
      if (!s) problems.push("The survey question names a survey that no longer exists: choose another in the block's settings.");
      else if (s.archivedAt) problems.push(`${s.name} is archived, so nobody could answer it: bring it back on its page, or choose another survey.`);
      else if (!asksInEmail(s)) problems.push(`${s.name}: ${EMAIL_KIND_REFUSAL}`);
      else asks.surveys[id] = surveyAsk(s);
    }
  }
  if (ids.sites.length) {
    const rows = await dbx.select().from(reviewSites).where(inArray(reviewSites.id, ids.sites));
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of ids.sites) {
      const s = byId.get(id);
      if (!s || s.removedAt) problems.push(`${s?.name ?? "A review site"} was removed from Reviews: choose another site in the review request block, or take it out.`);
      else asks.sites[id] = siteAsk(s);
    }
  }
  if (ids.programs.length) {
    const rows = await dbx.select().from(referralPrograms).where(inArray(referralPrograms.id, ids.programs));
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of ids.programs) {
      const p = byId.get(id);
      if (!p) problems.push("The referral link names a programme that no longer exists: choose another in the block's settings.");
      else if (p.closedAt) problems.push(`${p.name} is closed, so no referral through its links would count: reopen it on Referrals, or take the referral link out.`);
      else asks.programs[id] = programAsk(p);
    }
  }
  return { asks, problems };
}

export async function freezeAsks(dbx: DbOrTx, document: Pick<EmailDocument, "blocks">): Promise<Refused | FrozenAsks | null> {
  const ids = askIdsOf(document);
  if (!ids.surveys.length && !ids.sites.length && !ids.programs.length) return null;
  const { asks, problems } = await readAsks(dbx, document);
  return problems.length ? { error: problems[0]! } : asks;
}

/** Pure, from the ids: a signature, no query. */
export function askUrls(campaignId: string, contactId: string, baseUrl: string): AskUrls {
  return {
    answer: (surveyId, score) => answerUrl({ surveyId, campaignId, contactId }, score, baseUrl),
    testimonial: () => testimonialUrl({ contactId, campaignId }, baseUrl),
    referral: (programId) => referralUrl({ programId, contactId }, baseUrl),
    invite: (programId) => referralInviteUrl({ programId, contactId }, baseUrl),
  };
}

/**
 * For a release's fingerprint. Inside a transaction, `lock` holds those rows until the caller commits, so none can
 * change between the comparison and the release. Undefined when the email names none.
 */
export async function asksSeen(dbx: DbOrTx, document: Pick<EmailDocument, "blocks">, opts: { lock?: boolean } = {}): Promise<FrozenAsks | undefined> {
  const ids = askIdsOf(document);
  if (!ids.surveys.length && !ids.sites.length && !ids.programs.length) return undefined;
  const seen: FrozenAsks = { surveys: {}, sites: {}, programs: {} };
  if (ids.surveys.length) {
    const query = dbx.select().from(surveys).where(inArray(surveys.id, ids.surveys)).orderBy(surveys.id);
    for (const s of await (opts.lock ? query.for("share") : query)) if (asksInEmail(s)) seen.surveys[s.id] = surveyAsk(s);
  }
  if (ids.sites.length) {
    const query = dbx.select().from(reviewSites).where(inArray(reviewSites.id, ids.sites)).orderBy(reviewSites.id);
    for (const s of await (opts.lock ? query.for("share") : query)) seen.sites[s.id] = siteAsk(s);
  }
  if (ids.programs.length) {
    const query = dbx.select().from(referralPrograms).where(inArray(referralPrograms.id, ids.programs)).orderBy(referralPrograms.id);
    for (const p of await (opts.lock ? query.for("share") : query)) seen.programs[p.id] = programAsk(p);
  }
  return seen;
}
