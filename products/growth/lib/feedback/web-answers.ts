import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { and, eq, isNull, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { siteSurveys, sites, surveyWebAnswers, surveys } from "@/lib/db/schema";
import { honeypotName, readStartStamp } from "@/lib/forms/tokens";
import { newId } from "@/lib/ids";
import { linkTokens } from "@/lib/links/secrets";
import { tellPerson } from "@/lib/notifications/tell";
import { isPageDomainOrigin } from "@/lib/pages/domains";
import { looksLikeToken, visitorKeys } from "@/lib/pages/visits";
import { companyName } from "@/lib/company/name";
import { quoteAgreementOf, tellLowScore } from "./answers";
import { cleanWords } from "./clean";
import { nudgeAnswer } from "./fennec";
import type { KnownHow } from "./known";
import { OTHER_ID } from "./logic";
import { quoteFromWebAnswer } from "./testimonials";
import { bandOf } from "./score";
import { isScoreKind } from "./words";
import { queueScorePosts } from "./posts";
import { surveyAnswered } from "@/lib/outgoing-events/feedback";

/**
 * The one writer the public route calls. The guards, in order: the key's shape before any read; a live survey, else
 * `closed`; the Origin, else forbidden with no CORS; the honeypot, the start stamp and the answer's shape, else
 * `invalid`; the address's limit (an IPv6 one by its /64), held in memory, else `too_many`.
 * Kept: the page's path, cleaned, and the device by the window's width; never the browser string or the address it
 * came from.
 */

export const WEB_ANSWER_LIMITS = { body: 4096, other: 200, words: 2000, path: 300, minMs: 1500, maxMs: 86_400_000, perMinute: 10, perDay: 60, tokenMs: 30 * 60_000 } as const;

type SurveyRow = typeof surveys.$inferSelect;
type SiteSurveyRow = typeof siteSurveys.$inferSelect;
const tokens = linkTokens("growth-web-answer");

/** The second post that adds words carries it. */
export function webAnswerToken(answerId: string, now: Date = new Date()): string {
  const expiresMs = now.getTime() + WEB_ANSWER_LIMITS.tokenMs;
  return `${answerId}.${expiresMs}.${tokens.mint([answerId], { expiresMs })}`;
}

/** Null when it is not good. */
export function readWebAnswerToken(token: unknown, now: Date = new Date()): string | null {
  if (typeof token !== "string") return null;
  const [id, exp, sig] = token.split(".");
  const expiresMs = Number(exp);
  if (!id || !/^swa_[A-Za-z0-9]{8,40}$/.test(id) || !sig || !Number.isSafeInteger(expiresMs) || expiresMs < now.getTime()) return null;
  return tokens.verify([id], sig, { expiresMs }) ? id : null;
}

/** No query or fragment; a token, an address or a long number each `:id`, at most 300. */
export function cleanAnswerPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/")) return null;
  const path = raw.replace(/[?#].*$/, "");
  const parts = path.split("/").map((seg) => {
    let s = seg;
    try {
      s = decodeURIComponent(seg);
    } catch {
    }
    return s.includes("@") || looksLikeToken(s) || /\d{6,}/.test(s) ? ":id" : seg;
  });
  return parts.join("/").slice(0, WEB_ANSWER_LIMITS.path) || "/";
}

export type AnswerTarget = { via: "site"; survey: SurveyRow; siteSurvey: SiteSurveyRow; origins: string[] } | { via: "link"; survey: SurveyRow; siteSurvey: null };

export async function answerTarget(dbx: DbOrTx, key: string, now: Date = new Date()): Promise<AnswerTarget | "closed"> {
  const [onSite] = await dbx.select({ v: siteSurveys, s: surveys, site: sites }).from(siteSurveys).innerJoin(surveys, eq(surveys.id, siteSurveys.surveyId)).innerJoin(sites, eq(sites.id, siteSurveys.siteId)).where(eq(siteSurveys.publicKey, key)).limit(1);
  if (onSite) {
    const { v, s, site } = onSite;
    const live = v.onAt && !v.archivedAt && !s.archivedAt && !site.archivedAt && !site.switchedOffAt && (!v.startsAt || v.startsAt <= now) && (!v.endsAt || v.endsAt > now) && s.kind !== "pampas";
    if (!live) return "closed";
    if (v.stopAfter && (await siteSurveyAnswers(dbx, v.id)) >= v.stopAfter) return "closed";
    return { via: "site", survey: s, siteSurvey: v, origins: site.origins };
  }
  const [linked] = await dbx.select().from(surveys).where(eq(surveys.linkKey, key)).limit(1);
  if (linked && linked.linkOnAt && !linked.archivedAt && linked.kind !== "pampas") return { via: "link", survey: linked, siteSurvey: null };
  return "closed";
}

/** Not set aside: what its stop after N reads. */
export async function siteSurveyAnswers(dbx: DbOrTx, siteSurveyId: string): Promise<number> {
  const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM survey_web_answers WHERE site_survey_id = ${siteSurveyId} AND set_aside_at IS NULL`)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}

export async function answerOriginAllowed(target: AnswerTarget, origin: string | null): Promise<boolean> {
  if (!origin) return false;
  if (target.via === "site") return target.origins.includes(origin);
  return origin === new URL(env().BASE_URL).origin || (await isPageDomainOrigin(origin));
}

/** In memory, the address dropped. */
export function answerAllowed(surveyKey: string, ip: string | null): boolean {
  const at = `${surveyKey}:${visitorKeys(ip)[0]!.key}`;
  const minute = rateLimitInfo("growth-web-answer-minute", at, { max: WEB_ANSWER_LIMITS.perMinute, windowMs: 60_000 });
  if (!minute.ok) return false;
  return rateLimitInfo("growth-web-answer-day", at, { max: WEB_ANSWER_LIMITS.perDay, windowMs: 86_400_000 }).ok;
}

export type WebAnswerOutcome = { state: "done"; a: string; answerId: string } | { state: "invalid"; errors: Record<string, string> } | { state: "closed" } | { state: "too_many" };

const DEVICES = new Set(["phone", "tablet", "computer"]);

/** The target is read, its origin checked and the address limited by the caller. */
export async function recordWebAnswer(db: Db, target: AnswerTarget, form: URLSearchParams, now: Date = new Date(), who: { contactId: string; how: KnownHow } | null = null): Promise<WebAnswerOutcome> {
  const s = target.survey;
  const stampId = target.siteSurvey?.id ?? s.id;
  const errors: Record<string, string> = {};
  const trap = form.get(honeypotName(stampId));
  if (trap) return { state: "invalid", errors: { form: "trap" } };
  const started = readStartStamp(stampId, form.get("t"));
  const age = started === null ? -1 : now.getTime() - started;
  if (age < WEB_ANSWER_LIMITS.minMs || age > WEB_ANSWER_LIMITS.maxMs) return { state: "invalid", errors: { form: "stamp" } };

  const second = form.get("a");
  if (second !== null) {
    const id = readWebAnswerToken(second, now);
    if (!id) return { state: "invalid", errors: { a: "token" } };
    const comment = cleanWords(form.get("w"), WEB_ANSWER_LIMITS.words);
    const wording = form.get("q") === "1" && s.askQuote ? quoteAgreementOf(s, await companyName(db)) : "";
    const done = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(surveyWebAnswers)
        .set({ comment, wordsAt: now })
        .where(and(eq(surveyWebAnswers.id, id), eq(surveyWebAnswers.surveyId, s.id), isNull(surveyWebAnswers.wordsAt)))
        .returning({ id: surveyWebAnswers.id, contactId: surveyWebAnswers.contactId, score: surveyWebAnswers.score });
      // Only a person we know who kept their name on it, for a score it is offered to.
      if (row?.contactId && wording && row.score !== null && (s.quoteFromScore === null || row.score >= s.quoteFromScore)) {
        await quoteFromWebAnswer(tx, { answerId: id, contactId: row.contactId, comment, wording, now });
      }
      return row;
    });
    if (!done) return { state: "invalid", errors: { a: "used" } };
    return { state: "done", a: second, answerId: id };
  }

  let score: number | null = null;
  let choices: string[] = [];
  let other = "";
  let comment = "";
  if (isScoreKind(s.kind)) {
    const raw = form.get("s");
    const n = raw !== null && /^\d{1,2}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < s.scaleMin || n > s.scaleMax) errors.s = "scale";
    else score = n;
  } else if (s.kind === "choice") {
    const ids = [...new Set(form.getAll("c"))];
    const known = new Set([...s.choices.map((c) => c.id), ...(s.otherLabel ? [OTHER_ID] : [])]);
    if (!ids.length || ids.some((id) => !known.has(id)) || (!s.multiple && ids.length > 1)) errors.c = "choice";
    else choices = ids;
    if (choices.includes(OTHER_ID)) other = cleanWords(form.get("o"), WEB_ANSWER_LIMITS.other);
  } else {
    comment = cleanWords(form.get("w"), WEB_ANSWER_LIMITS.words);
    if (!comment) errors.w = "empty";
  }
  const device = form.get("d");
  if (Object.keys(errors).length) return { state: "invalid", errors };
  const id = newId("swa");
  const band = score === null ? null : bandOf(score, s);
  // Unless they ticked "Leave my name off this answer".
  const joined = who && form.get("anon") !== "1" ? who : null;
  await db.transaction(async (tx) => {
    await tx.insert(surveyWebAnswers).values({
      id,
      surveyId: s.id,
      siteSurveyId: target.siteSurvey?.id ?? null,
      via: target.via,
      score,
      band,
      contactId: joined?.contactId ?? null,
      joinedHow: joined?.how ?? null,
      choices,
      otherWords: other,
      comment,
      wordsAt: comment ? now : null,
      path: target.via === "site" ? cleanAnswerPath(form.get("p")) : null,
      device: device && DEVICES.has(device) ? (device as "phone" | "tablet" | "computer") : null,
      answeredAt: now,
    });
    // An anonymous low score counts and tells no one.
    if (joined && band === "low") await tellLowScore(tx, s, joined.contactId);
    if (band === "low") await queueScorePosts(tx, s, now);
    if (joined && score !== null) await nudgeAnswer(tx, id, now);
    // Never their words, and nothing for an answer that names nobody.
    if (joined && score !== null && (s.kind === "recommend" || s.kind === "rating")) {
      await surveyAnswered(tx, { answerId: id, contactId: joined.contactId, survey: { id: s.id, name: s.name, kind: s.kind, scaleMax: s.scaleMax }, score, now });
    }
    if (target.siteSurvey?.stopAfter) await stopAtCount(tx, target.siteSurvey, s);
  });
  return { state: "done", a: webAnswerToken(id, now), answerId: id };
}

/** Whoever turned it on is told, once. */
async function stopAtCount(tx: DbOrTx, v: SiteSurveyRow, s: SurveyRow): Promise<void> {
  if (!v.stopAfter || (await siteSurveyAnswers(tx, v.id)) < v.stopAfter) return;
  const [stopped] = await tx
    .update(siteSurveys)
    .set({ onAt: null, onFingerprint: null, stoppedReason: "count", updatedAt: new Date() })
    .where(and(eq(siteSurveys.id, v.id), sql`${siteSurveys.onAt} IS NOT NULL`))
    .returning({ id: siteSurveys.id });
  if (!stopped) return;
  await tellPerson(tx, v.onBy, {
    topic: "feedback",
    tone: "neutral",
    title: `${s.name} reached ${v.stopAfter.toLocaleString("en-GB")} answers and stopped showing`,
    href: `/sites/${v.siteId}`,
    groupKey: `site_survey:${v.id}`,
  });
}
