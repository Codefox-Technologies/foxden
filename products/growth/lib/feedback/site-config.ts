import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { reviewSites, siteSurveys, surveys } from "@/lib/db/schema";
import { honeypotName, startStamp } from "@/lib/forms/tokens";
import { companyName } from "@/lib/company/name";
import { quoteAgreementOf } from "./answers";
import { SURVEY_CARD_WORDS } from "./card-markup";
import { followUpsByBand, thanksByBand } from "./logic";
import { rulesOf, type SiteSurveyRules } from "./site-rules";
import { isScoreKind } from "./words";

/** Nothing in it is about a visitor. The site's own rules (on, archived, its origins) are the blog's config route's. */

export interface SiteSurveyData {
  key: string;
  kind: "recommend" | "rating" | "choice" | "words" | "pampas";
  q: string;
  min: number;
  max: number;
  lo: string;
  hi: string;
  bands: [number, number];
  choices: Array<{ id: string; label: string }>;
  multiple: boolean;
  other: string;
  fu: Record<string, string>;
  th: Record<string, string>;
  review: { label: string; url: string } | null;
  rules: SiteSurveyRules;
  share: number;
  again: "visit" | "days" | "answered";
  days: number | null;
  who: "everyone" | "known" | "unknown" | "segment";
  started: string;
  trap: string;
  /** Its public key: the team's name for it stays the team's. */
  debug: string;
  qt: { w: string; f: number | null } | null;
  /**
   * `keep=0`: Pampas keeps no draft in the visitor's browser. Its `q` is the form's own title, never the team's name
   * for the survey.
   */
  pf?: string;
}

export function framedAddress(address: string, siteSurveyKey: string): string | null {
  try {
    const u = new URL(address);
    u.searchParams.set("embed", "1");
    u.searchParams.set("keep", "0");
    u.searchParams.set("gw", siteSurveyKey);
    return u.toString();
  } catch {
    return null;
  }
}

export async function surveysFor(dbx: DbOrTx, siteId: string, now: Date = new Date()): Promise<SiteSurveyData[]> {
  const rows = await dbx
    .select({ v: siteSurveys, s: surveys })
    .from(siteSurveys)
    .innerJoin(surveys, eq(surveys.id, siteSurveys.surveyId))
    .where(
      and(
        eq(siteSurveys.siteId, siteId),
        isNull(siteSurveys.archivedAt),
        isNotNull(siteSurveys.onAt),
        isNull(surveys.archivedAt),
        or(isNull(siteSurveys.startsAt), lte(siteSurveys.startsAt, now)),
        or(isNull(siteSurveys.endsAt), gt(siteSurveys.endsAt, now)),
        // A longer survey only once a Pampas form is paired with it.
        or(inArray(surveys.kind, ["recommend", "rating", "choice", "words"]), and(eq(surveys.kind, "pampas"), isNotNull(surveys.pampasAddress))),
      ),
    )
    .orderBy(asc(siteSurveys.position), asc(siteSurveys.createdAt));
  const siteIds = [...new Set(rows.flatMap((r) => (r.s.reviewSiteId ? [r.s.reviewSiteId] : [])))];
  const review = siteIds.length ? await dbx.select().from(reviewSites).where(and(inArray(reviewSites.id, siteIds), isNull(reviewSites.removedAt))) : [];
  const company = rows.some((r) => r.s.askQuote && isScoreKind(r.s.kind)) ? await companyName(dbx) : "";
  return rows.map(({ v, s }) => {
    const r = review.find((x) => x.id === s.reviewSiteId && x.url && x.kind !== "own_page");
    const scored = isScoreKind(s.kind);
    const fu = scored ? followUpsByBand(s) : Object.fromEntries(Object.entries(s.followUpBy).filter(([, w]) => w));
    const th = scored ? thanksByBand(s) : Object.fromEntries(Object.entries(s.thanksBy).filter(([, w]) => w));
    return {
      key: v.publicKey,
      kind: s.kind as SiteSurveyData["kind"],
      q: s.question,
      min: s.scaleMin,
      max: s.scaleMax,
      lo: s.lowLabel,
      hi: s.highLabel,
      bands: [s.lowUpTo, s.highFrom],
      choices: s.choices,
      multiple: s.multiple,
      other: s.otherLabel,
      fu: fu as Record<string, string>,
      th: { ...(th as Record<string, string>), _: s.thanks },
      review: r ? { label: r.buttonLabel, url: r.url! } : null,
      rules: rulesOf(v.rules),
      share: v.share,
      again: v.again,
      days: v.againDays,
      who: v.who,
      started: startStamp(v.id, now.getTime()),
      trap: honeypotName(v.id),
      debug: v.publicKey,
      qt: s.askQuote && scored ? { w: quoteAgreementOf(s, company), f: s.quoteFromScore } : null,
      ...(s.kind === "pampas" ? { q: s.pampasForm?.title ?? "", pf: framedAddress(s.pampasAddress!, v.publicKey) ?? "" } : {}),
    };
  });
}

export function surveyWords(company: string) {
  return { ...SURVEY_CARD_WORDS, from: SURVEY_CARD_WORDS.from(company), again: "Nothing was kept. Try again in a moment." };
}
