import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { GROWTH_TIMELINE_MAX_EVENTS, type GrowthTimelineEvent } from "@codefox/shared/contracts/growth-fennec.ts";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import type { Band, SurveyKind } from "@/lib/db/schema";
import { tellFennec, type FennecTrouble } from "@/lib/fennec/client";
import { linked } from "@/lib/fennec/state";
import { enqueueJob } from "@/lib/jobs/service";
import { tellManagers } from "@/lib/notifications/tell";
import { cutWhole } from "./clean";
import { bandWord, FENNEC_COPY } from "./words";

/**
 * In batches of their own, so a Fennec that does not know answers yet stalls only these. Only contacts
 * mirrored from Fennec, only answers first given after the link was on and settled. Each is marked once
 * Fennec took its batch or passed over it, and a changed answer is not sent again. Nothing about
 * reviews, testimonials or referrals goes to Fennec.
 */

/** Since its last change, so a quick change of mind sends one answer. */
export const SETTLED_MS = 10 * 60_000;
const BATCH = GROWTH_TIMELINE_MAX_EVENTS;

interface AnswerRow {
  id: string;
  survey_id: string;
  survey_name: string;
  kind: SurveyKind;
  scale_max: number;
  contact_id: string;
  campaign_id: string;
  campaign_name: string;
  score: number;
  band: Band;
  comment: string;
  answered_at: string | Date;
  fennec_contact_id: string | null;
}

/**
 * Oldest first, given since the link was first on: an email's, or a scored website or link answer joined
 * to a contact, whose "campaign" is its survey, so Fennec's entry keeps its one shape. A set aside one
 * is never sent.
 */
export async function answerRows(dbx: DbOrTx, since: string, now: Date, limit = BATCH): Promise<AnswerRow[]> {
  const settled = new Date(now.getTime() - SETTLED_MS).toISOString();
  return (await dbx.execute(sql`
    SELECT * FROM (
      SELECT sa.id, sa.survey_id, s.name AS survey_name, s.kind, s.scale_max, sa.contact_id, sa.campaign_id, cp.name AS campaign_name,
        sa.score, sa.band, sa.comment, sa.answered_at, c.fennec_contact_id
      FROM survey_answers sa
      JOIN surveys s ON s.id = sa.survey_id
      JOIN campaigns cp ON cp.id = sa.campaign_id
      JOIN contacts c ON c.id = sa.contact_id
      WHERE sa.fennec_told_at IS NULL AND sa.fennec_set_aside_at IS NULL AND sa.set_aside_at IS NULL AND sa.first_answered_at >= ${since}::timestamptz
        AND sa.answered_at <= ${settled}::timestamptz
      UNION ALL
      SELECT wa.id, wa.survey_id, s.name, s.kind, s.scale_max, wa.contact_id, coalesce(wa.site_survey_id, wa.survey_id),
        CASE WHEN wa.via = 'site' THEN ${FENNEC_COPY.onSite} || coalesce(': ' || st.name, '') ELSE ${FENNEC_COPY.byLink} END,
        wa.score, wa.band, wa.comment, wa.answered_at, c.fennec_contact_id
      FROM survey_web_answers wa
      JOIN surveys s ON s.id = wa.survey_id
      JOIN contacts c ON c.id = wa.contact_id
      LEFT JOIN site_surveys v ON v.id = wa.site_survey_id
      LEFT JOIN sites st ON st.id = v.site_id
      WHERE wa.fennec_told_at IS NULL AND wa.set_aside_at IS NULL AND wa.score IS NOT NULL AND wa.answered_at >= ${since}::timestamptz
        AND coalesce(wa.words_at, wa.answered_at) <= ${settled}::timestamptz
    ) a
    ORDER BY a.answered_at, a.id
    LIMIT ${limit}`)) as unknown as AnswerRow[];
}

const isWebAnswer = (id: string) => id.startsWith("swa_");

export function answerEvent(r: AnswerRow & { fennec_contact_id: string }): GrowthTimelineEvent {
  const base = env().BASE_URL.replace(/\/+$/, "");
  return {
    kind: "answered",
    contactId: r.fennec_contact_id,
    campaignId: r.campaign_id,
    campaignName: r.campaign_name.trim() || "An email",
    campaignUrl: isWebAnswer(r.id) ? `${base}/contacts/${encodeURIComponent(r.contact_id)}` : `${base}/campaigns/${encodeURIComponent(r.campaign_id)}`,
    at: new Date(r.answered_at).toISOString(),
    answer: {
      answerId: r.id,
      // By its id, whatever it is called: Fennec keeps one open task per contact and survey.
      surveyId: r.survey_id,
      surveyName: cutWhole(r.survey_name, 120),
      score: r.score,
      scaleMax: r.scale_max,
      band: r.band,
      bandWord: bandWord(r.kind, r.band),
      comment: cutWhole(r.comment, 500),
      raise: r.band === "low",
      url: `${base}/contacts/${encodeURIComponent(r.contact_id)}`,
    },
  };
}

/** Fennec read the batch and refused it as it is: it will refuse it again, whenever it is sent. */
const forGood = (why: FennecTrouble, status: number | undefined) => why === "refused" && (status === 400 || status === 413 || status === 422);

/**
 * `trouble` leaves the answers unmarked, to go again. A batch refused for good is sent again one answer
 * at a time, so one answer never holds back the rest: when Fennec takes some, each refused one is set
 * aside and every manager told; when it takes none, Fennec takes no answers yet, and they all wait.
 */
export async function reportAnswers(db: Db, since: string, now: () => Date, budget: number): Promise<{ events: number; requests: number; more: boolean; trouble: FennecTrouble | null }> {
  let requests = 0;
  let events = 0;
  const aside = new Set<string>();
  for (;;) {
    if (requests >= budget) return { events, requests, more: true, trouble: null };
    const rows = await answerRows(db, since, now());
    if (rows.length === 0) return { events, requests, more: false, trouble: null };
    const batch = rows.filter((r): r is AnswerRow & { fennec_contact_id: string } => Boolean(r.fennec_contact_id)).map(answerEvent);
    if (batch.length) {
      requests++;
      const batchId = `gta_${createHash("sha256").update(batch.map((e) => (e.kind === "answered" ? e.answer.answerId : "")).join("\n")).digest("hex").slice(0, 40)}`;
      const asked = await tellFennec({ batchId, events: batch });
      // Refused alone, an answer may be refused because Fennec takes no answers yet (an older one): it waits,
      // unmarked.
      if (!asked.ok && (batch.length === 1 || !forGood(asked.why, asked.status))) return { events, requests, more: false, trouble: asked.why };
      if (!asked.ok) {
        const refused: typeof batch = [];
        let took = 0;
        for (const one of batch) {
          requests++;
          const alone = await tellFennec({ batchId: `gta_${one.kind === "answered" ? one.answer.answerId : ""}`, events: [one] });
          if (alone.ok) took++;
          else if (forGood(alone.why, alone.status)) refused.push(one);
          else return { events: events + took, requests, more: false, trouble: alone.why };
        }
        // Every one refused: it is Fennec that takes no answers, not one answer that it cannot take.
        if (took === 0) return { events, requests, more: false, trouble: asked.why };
        events += took;
        for (const one of refused) {
          if (one.kind !== "answered") continue;
          const { answerId, surveyName } = one.answer;
          aside.add(answerId);
          await setAside(db, answerId, surveyName, rows.find((r) => r.id === answerId)!.contact_id, now());
        }
      } else events += batch.length;
    }
    // Taken, or a contact Fennec does not have (passed over): marked, so the next pass reads on. One set
    // aside is not.
    const told = rows.map((r) => r.id).filter((id) => !aside.has(id));
    const byEmail = told.filter((id) => !isWebAnswer(id));
    const onWeb = told.filter(isWebAnswer);
    if (byEmail.length) await db.execute(sql`UPDATE survey_answers SET fennec_told_at = ${now().toISOString()} WHERE id IN ${byEmail}`);
    if (onWeb.length) await db.execute(sql`UPDATE survey_web_answers SET fennec_told_at = ${now().toISOString()} WHERE id IN ${onWeb}`);
  }
}

/** Never sent again, and every manager told which survey's answer it was. */
async function setAside(db: Db, answerId: string, surveyName: string, contactId: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    // A website answer has no column of its own for it: marked told, so it is never sent again either.
    if (isWebAnswer(answerId)) await tx.execute(sql`UPDATE survey_web_answers SET fennec_told_at = ${now.toISOString()} WHERE id = ${answerId}`);
    else await tx.execute(sql`UPDATE survey_answers SET fennec_set_aside_at = ${now.toISOString()} WHERE id = ${answerId}`);
    await tellManagers(tx, { topic: "feedback", tone: "warning", title: FENNEC_COPY.setAside(surveyName), href: `/contacts/${contactId}`, groupKey: `fennec-set-aside:${answerId}` });
  });
}

/** A report run once the answer has settled (the regular run would find it too). */
export async function nudgeAnswer(tx: DbOrTx, answerId: string, now: Date): Promise<void> {
  if (!linked()) return;
  await enqueueJob(tx, "fennec.report", { once: true }, { runAt: new Date(now.getTime() + SETTLED_MS + 5_000), idempotencyKey: `fennec.report:answer:${answerId}:${now.getTime()}` });
}
