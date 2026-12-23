import { and, desc, eq, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { clampLimit } from "@codefox/shared/list/params.ts";
import { readerCompany, type ReaderCompany } from "@/lib/campaigns/reader";
import type { Db, DbOrTx } from "@/lib/db/client";
import { campaigns, contacts, surveyAnswers, surveys, type Band, type SurveyKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { tellPerson, managerIds } from "@/lib/notifications/tell";
export { cleanWords } from "./clean";
import type { AskSurvey } from "./ask-shapes";
import { cleanWords } from "./clean";
import { followUpsByBand, thanksByBand } from "./logic";
import { bandOf } from "./score";
import { ownPage } from "./reviews";
import { answerWords, quoteFromAnswer } from "./testimonials";
import { nudgeAnswer } from "./fennec";
import { queueScorePosts } from "./posts";
import { readAnswerToken, type AnswerParts } from "./tokens";
import { bandWord, quoteAgreementDefault, SURVEY_LIMITS } from "./words";
import { surveyAnswered } from "@/lib/outgoing-events/feedback";
import { decodeCursor, encodeCursor } from "@/lib/cursor";

/**
 * Opening the page never records anything (a mail scanner opens every link in a message, often within seconds): the
 * score counts only when the reader presses Send, which no scanner does. A reader's act writes no activity entry.
 */

const ASKED_STATES = ["sent", "delivered", "complained"] as const;

export interface AnswerSurvey extends AskSurvey {
  id: string;
  name: string;
  followUp: string;
  followUps: Record<Band, string>;
  /** For the page to know a chosen score's band. */
  bands: { lowUpTo: number; highFrom: number };
  thanks: string;
  thanksByBand: Record<Band, string>;
  askQuote: boolean;
  quoteAgreement: string;
  reviewSiteId: string | null;
}

export type AnswerPageView =
  | { state: "bad"; company: ReaderCompany }
  | { state: "gone"; company: ReaderCompany }
  /** A customer who let it quote them still reaches their words' own page. */
  | { state: "closed"; company: ReaderCompany; survey: { name: string }; words: AnswerWords | null }
  | {
      state: "open";
      company: ReaderCompany;
      survey: AnswerSurvey;
      chosen: number | null;
      /**
       * Nothing more: a link never shows earlier words, a score, a name or a company, since whoever it was forwarded to
       * sees what it shows.
       */
      previous: { answeredAt: Date } | null;
      /** Its own page, where they can always take the words back. */
      words: AnswerWords | null;
      closesAt: Date;
      /** `fromScore` null: every score. */
      quote: { wording: string; fromScore: number | null } | null;
    };

export type AnswerWords = NonNullable<Awaited<ReturnType<typeof answerWords>>>;

interface Round {
  parts: AnswerParts;
  survey: typeof surveys.$inferSelect;
  /** As it went in this round's email: an answer is read against this scale. */
  asked: AskSurvey;
  sentAt: Date;
}

/** `bad` for a token this server did not sign or a round it does not know; `gone` for a reader erased. */
async function roundOf(dbx: DbOrTx, token: string): Promise<Round | "bad" | "gone"> {
  const parts = readAnswerToken(token);
  if (!parts) return "bad";
  const [survey] = await dbx.select().from(surveys).where(eq(surveys.id, parts.surveyId)).limit(1);
  const [campaign] = await dbx.select({ frozen: campaigns.frozen }).from(campaigns).where(eq(campaigns.id, parts.campaignId)).limit(1);
  const asked = campaign?.frozen?.asks?.surveys[parts.surveyId];
  if (!survey || !asked) return "bad";
  const [contact] = await dbx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, parts.contactId)).limit(1);
  if (!contact) return "gone";
  const rows = (await dbx.execute(sql`
    SELECT sent_at FROM campaign_recipients WHERE campaign_id = ${parts.campaignId} AND contact_id = ${parts.contactId} AND state IN ${[...ASKED_STATES]} LIMIT 1`)) as unknown as Array<{ sent_at: Date | string | null }>;
  const sent = rows[0];
  if (!sent) return "bad";
  return { parts, survey, asked, sentAt: new Date(sent.sent_at ?? Date.now()) };
}

const closesAt = (r: Round): Date => new Date(r.sentAt.getTime() + r.survey.openDays * 86_400_000);
const isClosed = (r: Round, now: Date): boolean => r.survey.archivedAt !== null || now.getTime() > closesAt(r).getTime();

export const quoteAgreementOf = (survey: Pick<typeof surveys.$inferSelect, "quoteAgreement">, company: string): string => survey.quoteAgreement || quoteAgreementDefault(company);

const surveyView = (r: Round, company: string): AnswerSurvey => ({
  ...r.asked,
  id: r.survey.id,
  name: r.survey.name,
  followUp: r.survey.followUp,
  followUps: followUpsByBand(r.survey),
  bands: { lowUpTo: r.survey.lowUpTo, highFrom: r.survey.highFrom },
  thanks: r.survey.thanks,
  thanksByBand: thanksByBand(r.survey),
  askQuote: r.survey.askQuote,
  quoteAgreement: quoteAgreementOf(r.survey, company),
  reviewSiteId: (r.survey as { reviewSiteId?: string | null }).reviewSiteId ?? null,
});

/** A score from a link or a form: a whole number on the scale, or null. */
export function scoreOn(raw: unknown, scale: Pick<AskSurvey, "scaleMin" | "scaleMax">): number | null {
  const s = typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : "";
  if (!/^\d{1,2}$/.test(s)) return null;
  const n = Number(s);
  return n >= scale.scaleMin && n <= scale.scaleMax ? n : null;
}

/**
 * Not once this answer has made one: agreed words are never given again through the same link. Below
 * `quote_from_score` the box is not shown and `recordAnswer` keeps no quote.
 */
async function quoteOffer(db: Db, round: Round, words: AnswerWords | null, company: string): Promise<{ wording: string; fromScore: number | null } | null> {
  const followUps = Object.values(followUpsByBand(round.survey));
  if (!round.survey.askQuote || !followUps.some(Boolean) || words) return null;
  return (await ownPage(db)) ? { wording: quoteAgreementOf(round.survey, company), fromScore: round.survey.quoteFromScore } : null;
}

/** What the page's `issued` digest binds. Null for a link that opens no form. */
export async function answerFormWords(db: Db, token: string, now: Date = new Date()): Promise<string | null> {
  const view = await readAnswerPage(db, token, undefined, now);
  return view.state === "open" ? (view.quote?.wording ?? "") : null;
}

export async function readAnswerPage(db: Db, token: string, chosen: unknown, now: Date = new Date()): Promise<AnswerPageView> {
  const company = await readerCompany(db);
  const round = await roundOf(db, token);
  if (round === "bad") return { state: "bad", company };
  if (round === "gone") return { state: "gone", company };
  const answerId = (
    await db
      .select({ id: surveyAnswers.id })
      .from(surveyAnswers)
      .where(and(eq(surveyAnswers.surveyId, round.parts.surveyId), eq(surveyAnswers.campaignId, round.parts.campaignId), eq(surveyAnswers.contactId, round.parts.contactId)))
      .limit(1)
  )[0]?.id ?? null;
  const words = await answerWords(db, answerId);
  if (isClosed(round, now)) return { state: "closed", company, survey: { name: round.survey.name }, words };
  const [previous] = await db
    .select({ answeredAt: surveyAnswers.answeredAt })
    .from(surveyAnswers)
    .where(and(eq(surveyAnswers.surveyId, round.parts.surveyId), eq(surveyAnswers.campaignId, round.parts.campaignId), eq(surveyAnswers.contactId, round.parts.contactId)))
    .limit(1);
  return {
    state: "open",
    company,
    survey: surveyView(round, company.name),
    chosen: scoreOn(chosen, round.asked),
    previous: previous ?? null,
    words,
    closesAt: closesAt(round),
    quote: await quoteOffer(db, round, words, company.name),
  };
}


export interface AnswerInput {
  score: unknown;
  comment?: unknown;
  /** With the sentence it showed. */
  quote?: { on: boolean; name?: unknown; nameAs?: unknown; detail?: unknown; wording?: string };
}

export interface RequestFacts {
  ip: string | null;
  userAgent: string | null;
}

/**
 * The one writer of answers. `long`: words over the limit, and nothing is kept. A second Send on the same round
 * replaces the answer (its first time is kept), and it becomes the reader's newest for the survey.
 */
export async function recordAnswer(db: Db, token: string, input: AnswerInput, request: RequestFacts, now: Date = new Date()): Promise<"done" | "invalid" | "long" | "closed" | "gone"> {
  const round = await roundOf(db, token);
  if (round === "bad") return "invalid";
  if (round === "gone") return "gone";
  if (isClosed(round, now)) return "closed";
  const score = scoreOn(input.score, round.asked);
  if (score === null) return "invalid";
  // Words over the limit are refused, never cut.
  const comment = cleanWords(input.comment, Number.MAX_SAFE_INTEGER);
  if (comment.length > SURVEY_LIMITS.comment) return "long";
  const band = bandOf(score, round.survey);
  const { surveyId, campaignId, contactId } = round.parts;
  const wording = round.survey.askQuote ? (input.quote?.wording ?? quoteAgreementOf(round.survey, (await readerCompany(db)).name)) : "";
  return db.transaction(async (tx) => {
    // One reader at a time: two Sends from two tabs settle in order, and their newest answer is one row.
    const [locked] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactId)).for("update").limit(1);
    if (!locked) return "gone";
    const [before] = await tx.select().from(surveyAnswers).where(and(eq(surveyAnswers.surveyId, surveyId), eq(surveyAnswers.campaignId, campaignId), eq(surveyAnswers.contactId, contactId))).limit(1);
    const [row] = await tx
      .insert(surveyAnswers)
      .values({ id: newId("ans"), surveyId, campaignId, contactId, score, band, comment, latest: true, firstAnsweredAt: now, answeredAt: now })
      .onConflictDoUpdate({
        target: [surveyAnswers.surveyId, surveyAnswers.campaignId, surveyAnswers.contactId],
        set: { score, band, comment, latest: true, answeredAt: now },
      })
      .returning();
    await tx
      .update(surveyAnswers)
      .set({ latest: false })
      .where(and(eq(surveyAnswers.surveyId, surveyId), eq(surveyAnswers.contactId, contactId), sql`${surveyAnswers.id} <> ${row!.id}`, eq(surveyAnswers.latest, true)));
    if (band === "low" && before?.band !== "low") {
      await tellLowScore(tx, round.survey, contactId);
      await queueScorePosts(tx, round.survey, now);
    }
    // The score only; never what they wrote.
    const { id, name, kind, scaleMax } = round.survey;
    if (kind === "recommend" || kind === "rating") await surveyAnswered(tx, { answerId: row!.id, contactId, survey: { id, name, kind, scaleMax }, score, now });
    await nudgeAnswer(tx, row!.id, now);
    // Unticked, withdrawn. Below the survey's quote_from_score the box was never offered, and nothing changes.
    if (round.survey.askQuote && (round.survey.quoteFromScore === null || score >= round.survey.quoteFromScore)) {
      await quoteFromAnswer(tx, { answerId: row!.id, contactId, campaignId, comment, quote: input.quote, wording, request, now });
    }
    return "done";
  });
}

/**
 * The thank-you page is told the band by its redirect and never reads an answer itself. Null when the survey thanks
 * everyone alike.
 */
export async function answerBand(dbx: DbOrTx, token: string): Promise<Band | null> {
  const parts = readAnswerToken(token);
  if (!parts) return null;
  const [row] = await dbx
    .select({ band: surveyAnswers.band, thanksBy: surveys.thanksBy })
    .from(surveyAnswers)
    .innerJoin(surveys, eq(surveys.id, surveyAnswers.surveyId))
    .where(and(eq(surveyAnswers.surveyId, parts.surveyId), eq(surveyAnswers.campaignId, parts.campaignId), eq(surveyAnswers.contactId, parts.contactId)))
    .limit(1);
  return row && Object.values(row.thanksBy).some(Boolean) ? row.band : null;
}

/** Every manager when nobody is named or they are gone. A second low score from the same person folds into the first. */
export async function tellLowScore(tx: DbOrTx, survey: Pick<typeof surveys.$inferSelect, "id" | "name" | "followupUserId">, contactId: string): Promise<void> {
  const notice = {
    topic: "feedback" as const,
    tone: "warning" as const,
    title: `A low score on ${survey.name}`,
    href: `/contacts/${contactId}`,
    groupKey: `survey:${survey.id}:${contactId}`,
  };
  const exists = survey.followupUserId ? (await tx.execute(sql`SELECT 1 FROM users WHERE id = ${survey.followupUserId}`)).length > 0 : false;
  if (exists) return tellPerson(tx, survey.followupUserId, notice);
  for (const id of await managerIds(tx)) await tellPerson(tx, id, notice);
}

// ---- the team's side -------------------------------------------------------------------------------------------

export type AnswerFilter = "all" | "low" | "middle" | "high" | "with_words" | "to_follow_up" | "set_aside";

export interface AnswerRow {
  id: string;
  surveyId: string;
  surveyName: string;
  kind: SurveyKind;
  campaignId: string;
  campaignName: string;
  contactId: string;
  contactName: string | null;
  contactEmail: string;
  score: number;
  scaleMax: number;
  band: Band;
  bandWord: string;
  comment: string;
  latest: boolean;
  answeredAt: Date;
  handledAt: Date | null;
  handledByName: string | null;
  handledNote: string | null;
  /** Left out of every figure. */
  setAside: { at: Date; byName: string | null; reason: string } | null;
}

export async function listAnswers(
  dbx: DbOrTx,
  opts: { surveyId?: string; contactId?: string; campaignId?: string; filter?: AnswerFilter; after?: string | null; limit?: number },
): Promise<{ rows: AnswerRow[]; next: string | null }> {
  const limit = clampLimit(opts.limit, { fallback: 50, max: 200 });
  const where: SQL[] = [];
  if (opts.surveyId) where.push(eq(surveyAnswers.surveyId, opts.surveyId));
  if (opts.contactId) where.push(eq(surveyAnswers.contactId, opts.contactId));
  if (opts.campaignId) where.push(eq(surveyAnswers.campaignId, opts.campaignId));
  const f = opts.filter ?? "all";
  if (f === "low" || f === "middle" || f === "high") where.push(eq(surveyAnswers.band, f));
  if (f === "with_words") where.push(sql`${surveyAnswers.comment} <> ''`);
  if (f === "to_follow_up") where.push(and(eq(surveyAnswers.band, "low"), isNull(surveyAnswers.handledAt), isNull(surveyAnswers.setAsideAt))!);
  if (f === "set_aside") where.push(sql`${surveyAnswers.setAsideAt} IS NOT NULL`);
  const at = opts.after ? decodeCursor(opts.after) : null;
  if (at) where.push(or(lt(surveyAnswers.answeredAt, at.at), and(eq(surveyAnswers.answeredAt, at.at), lt(surveyAnswers.id, at.id)))!);
  const rows = await dbx
    .select({
      a: surveyAnswers,
      surveyName: surveys.name,
      kind: surveys.kind,
      scaleMax: surveys.scaleMax,
      campaignName: campaigns.name,
      first: contacts.firstName,
      last: contacts.lastName,
      email: contacts.email,
      handledByName: sql<string | null>`(SELECT u.name FROM users u WHERE u.id = ${surveyAnswers.handledBy})`,
      setAsideByName: sql<string | null>`(SELECT u.name FROM users u WHERE u.id = ${surveyAnswers.setAsideBy})`,
    })
    .from(surveyAnswers)
    .innerJoin(surveys, eq(surveys.id, surveyAnswers.surveyId))
    .innerJoin(campaigns, eq(campaigns.id, surveyAnswers.campaignId))
    .innerJoin(contacts, eq(contacts.id, surveyAnswers.contactId))
    .where(and(...where))
    .orderBy(desc(surveyAnswers.answeredAt), desc(surveyAnswers.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit).map((r) => ({
    id: r.a.id,
    surveyId: r.a.surveyId,
    surveyName: r.surveyName,
    kind: r.kind,
    campaignId: r.a.campaignId,
    campaignName: r.campaignName,
    contactId: r.a.contactId,
    contactName: [r.first, r.last].filter(Boolean).join(" ") || null,
    contactEmail: r.email,
    score: r.a.score,
    scaleMax: r.scaleMax,
    band: r.a.band,
    bandWord: bandWord(r.kind, r.a.band),
    comment: r.a.comment,
    latest: r.a.latest,
    answeredAt: r.a.answeredAt,
    handledAt: r.a.handledAt,
    handledByName: r.handledByName,
    handledNote: r.a.handledNote,
    setAside: r.a.setAsideAt ? { at: r.a.setAsideAt, byName: r.setAsideByName, reason: r.a.setAsideReason ?? "" } : null,
  }));
  const last = page.at(-1);
  return { rows: page, next: rows.length > limit && last ? encodeCursor(last.answeredAt, last.id) : null };
}
