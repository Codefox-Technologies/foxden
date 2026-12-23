import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import {
  pampasGrowthSurveyPairSchema,
  pampasGrowthSurveyResponseSchema,
  type PampasGrowthSurveyPairAnswer,
  type PampasGrowthSurveyRefusal,
  type PampasGrowthSurveyResponseAnswer,
  type PampasGrowthSurveysAnswer,
} from "@codefox/shared/contracts/pampas-growth.ts";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, knownHandles, pampasSurveyAnswers, siteSurveys, surveys, type PampasQuestion } from "@/lib/db/schema";
import { erasedNoesOf } from "@/lib/audience/erased-noes";
import { newPublicKey } from "@/lib/forms/tokens";
import { newId } from "@/lib/ids";
import { pampasLinked, PAMPAS_COPY } from "@/lib/forms/pampas";
import type { Via } from "@/lib/outward/hold";
import { companyName } from "@/lib/company/name";
import { recordPampasAnswer } from "@/lib/scoring/activity/record";
import { pampasBand } from "./pampas-band";
import { SURVEY_REFUSE, surveyDefaults } from "./words";

/**
 * Files and signatures never arrive. An answer joins a person by a proof only: the handle Growth's own email link
 * carried (within 30 days), or an address Pampas proved by a code that is exactly one contact's. A typed address
 * never joins and is never kept. An archived or erased contact is never joined.
 * Everything is off while `GROWTH_PAMPAS_SECRET` is unset.
 */

type SurveyRow = typeof surveys.$inferSelect;

export const HANDLE_DAYS = 30;

export const PAMPAS_SURVEY_COPY = {
  finish: (name: string) => `Finish in Pampas: open the form's Destinations, add ${HEAD.name} survey and choose ${name}.`,
  waiting: "Waiting for Pampas: no Pampas form is paired with it yet.",
  linkNoName: `A link carries no name: answers through it are not joined. Invite people from ${HEAD.name} for joined answers.`,
  notJoined: {
    typed_address: "Not joined: the address was typed, not proven",
    no_address: "Not joined: no address",
    link_other_address: "Not joined: the email link was forwarded, and another address was proven",
    no_contact: "Not joined: the proven address is nobody we know",
    stale_link: "Not joined: the email link was too old",
    contact_gone: "Not joined: that person is no longer here",
  } as Record<NotJoined, string>,
} as const;

export type NotJoined = "typed_address" | "no_address" | "link_other_address" | "no_contact" | "stale_link" | "contact_gone";
export type JoinedHow = "email_link" | "remembered" | "proven_address";

/** It shows nothing until a person adds it as a destination in Pampas, so the hold has nothing to wait on. */
export async function connectPampasSurvey(db: Db, by: User, input: { name?: unknown }, _via: Via): Promise<Refused | SurveyRow> {
  if (!pampasLinked()) return { error: PAMPAS_COPY.notLinked };
  const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (!name) return { error: SURVEY_REFUSE.nameEmpty };
  if (name.length > 120) return { error: SURVEY_REFUSE.nameLong };
  const company = await companyName(db);
  const defaults = surveyDefaults("pampas", company);
  return db.transaction(async (tx) => {
      const [row] = await tx
        .insert(surveys)
        .values({
          id: newId("svy"),
          name,
          kind: "pampas",
          question: defaults.question,
          lowLabel: "",
          highLabel: "",
          scaleMin: 0,
          scaleMax: 0,
          lowUpTo: 0,
          highFrom: 0,
          followUp: "",
          thanks: defaults.thanks,
          // The key Pampas's destination names it by. A Pampas survey has no other use for the link key.
          linkKey: newPublicKey(),
          createdBy: by.id,
          updatedBy: by.id,
        })
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "survey.created", targetType: "survey", targetId: row!.id, meta: { kind: "pampas" } });
      return row!;
  });
}

export async function pampasSurveysList(dbx: DbOrTx): Promise<PampasGrowthSurveysAnswer> {
  const rows = await dbx
    .select()
    .from(surveys)
    .where(and(eq(surveys.kind, "pampas"), isNull(surveys.archivedAt), sql`${surveys.linkKey} IS NOT NULL`))
    .orderBy(asc(surveys.name))
    .limit(200);
  return { surveys: rows.map((s) => ({ key: s.linkKey!, name: s.name.slice(0, 120), paired_with: s.pampasForm?.key ?? null })) };
}

export type SurveyDoorAnswer<T> = { status: 200; body: T } | { status: 400 | 404 | 410 | 422; body: PampasGrowthSurveyRefusal };
const refusal = (status: 400 | 404 | 410 | 422, error: PampasGrowthSurveyRefusal["error"], message: string) => ({ status, body: { error, message } }) as const;

const parse = <T>(raw: string, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }): T | null => {
  try {
    const read = schema.safeParse(JSON.parse(raw));
    return read.success ? read.data : null;
  } catch {
    return null;
  }
};

async function pampasSurveyByKey(dbx: DbOrTx, key: string): Promise<SurveyRow | null> {
  const [row] = await dbx.select().from(surveys).where(and(eq(surveys.linkKey, key), eq(surveys.kind, "pampas"))).limit(1);
  return row ?? null;
}

/**
 * The first Pampas form to pair is the one, held in one statement so two first pairs cannot both win; the same form
 * pairs again on each publish.
 */
export async function receivePampasSurveyPair(db: Db, rawBody: string, now: Date = new Date()): Promise<SurveyDoorAnswer<PampasGrowthSurveyPairAnswer>> {
  const d = parse(rawBody, pampasGrowthSurveyPairSchema);
  if (!d) return refusal(400, "bad_request", "The pair does not have the shape the contract names.");
  const survey = await pampasSurveyByKey(db, d.growth_survey_key);
  if (!survey) return refusal(404, "unknown_survey", `${HEAD.name} has no Pampas survey with that key.`);
  if (survey.archivedAt) return refusal(410, "archived_survey", `That ${HEAD.name} survey is archived: it takes no answers.`);
  const ref = { key: d.pampas_form.key, title: d.pampas_form.title, version: d.pampas_form.version };
  const questions: PampasQuestion[] = d.questions.map((q) => ({ key: q.key, type: q.type, label: q.label, ...(q.options ? { options: q.options } : {}), ...(q.scale ? { scale: q.scale } : {}) }));
  const [paired] = await db
    .update(surveys)
    .set({ pampasForm: ref, pampasAddress: d.pampas_form.address, pampasQuestions: questions, updatedAt: now })
    .where(and(eq(surveys.id, survey.id), sql`(${surveys.pampasForm} IS NULL OR ${surveys.pampasForm}->>'key' = ${d.pampas_form.key})`))
    .returning({ id: surveys.id, name: surveys.name });
  if (!paired) return refusal(422, "paired_elsewhere", `Another Pampas form is that ${HEAD.name} survey already.`);
  if (!survey.pampasForm) await writeAudit(db, { actor: { type: "system" }, action: "survey.pampas_paired", targetType: "survey", targetId: survey.id, meta: { version: d.pampas_form.version } });
  return { status: 200, body: { state: "paired", survey_name: paired.name.slice(0, 120) } };
}

/** A handle does not count when Pampas proved another address on the same response. */
export async function joinOf(dbx: DbOrTx, d: { submitted_at: string; email_proven: string | null; email_typed: string | null; hidden: { gk?: string } }): Promise<{ contactId: string; how: JoinedHow } | { notJoined: NotJoined }> {
  const at = new Date(d.submitted_at);
  const live = async (id: string): Promise<{ email: string } | null> => {
    const [c] = await dbx.select({ email: contacts.normalizedEmail, archivedAt: contacts.archivedAt }).from(contacts).where(eq(contacts.id, id)).limit(1);
    if (!c || c.archivedAt) return null;
    return (await erasedNoesOf(dbx, [c.email])).get(c.email) ? null : { email: c.email };
  };
  if (d.hidden.gk) {
    const [h] = await dbx
      .select({ contactId: knownHandles.contactId, madeAt: knownHandles.madeAt, linkId: knownHandles.linkId })
      .from(knownHandles)
      .where(eq(knownHandles.handle, d.hidden.gk))
      .limit(1);
    const fresh = h && h.madeAt.getTime() <= at.getTime() + 60_000 && at.getTime() - h.madeAt.getTime() <= HANDLE_DAYS * 86_400_000;
    if (h && fresh) {
      const c = await live(h.contactId);
      if (!c) return { notJoined: "contact_gone" };
      if (d.email_proven && d.email_proven !== c.email) return { notJoined: "link_other_address" };
      // A handle framed on the website has no email link behind it: it says so.
      return { contactId: h.contactId, how: h.linkId ? "email_link" : "remembered" };
    }
    if (!d.email_proven) return { notJoined: "stale_link" };
  }
  if (d.email_proven) {
    const found = await dbx.select({ id: contacts.id }).from(contacts).where(eq(contacts.normalizedEmail, d.email_proven)).limit(2);
    if (found.length !== 1) return { notJoined: "no_contact" };
    if (!(await live(found[0]!.id))) return { notJoined: "contact_gone" };
    return { contactId: found[0]!.id, how: "proven_address" };
  }
  return { notJoined: d.email_typed ? "typed_address" : "no_address" };
}

/**
 * Its signature is already checked. Only the paired form's responses are taken; answers to questions the pair did not
 * name are left out.
 */
export async function receivePampasSurveyAnswer(db: Db, rawBody: string, now: Date = new Date()): Promise<SurveyDoorAnswer<PampasGrowthSurveyResponseAnswer>> {
  const d = parse(rawBody, pampasGrowthSurveyResponseSchema);
  if (!d) return refusal(400, "bad_request", "The response does not have the shape the contract names.");
  const survey = await pampasSurveyByKey(db, d.growth_survey_key);
  if (!survey) return refusal(404, "unknown_survey", `${HEAD.name} has no Pampas survey with that key.`);
  if (survey.archivedAt) return refusal(410, "archived_survey", `That ${HEAD.name} survey is archived: it takes no answers.`);
  if (!survey.pampasForm || survey.pampasForm.key !== d.pampas_form.key) return refusal(422, "paired_elsewhere", `That ${HEAD.name} survey is another Pampas form's.`);
  const [seen] = await db.select({ joined: pampasSurveyAnswers.contactId }).from(pampasSurveyAnswers).where(and(eq(pampasSurveyAnswers.surveyId, survey.id), eq(pampasSurveyAnswers.responseId, d.response_id))).limit(1);
  if (seen) return { status: 200, body: { state: "done", joined: seen.joined !== null, repeat: true } };
  const asked = new Set(survey.pampasQuestions.map((q) => q.key));
  const answers = d.answers.filter((a) => asked.has(a.key));
  const scored = pampasBand(survey.pampasQuestions, answers);
  const join = await joinOf(db, d);
  let siteSurveyId: string | null = null;
  if (d.hidden.gw) {
    const [v] = await db.select({ id: siteSurveys.id }).from(siteSurveys).where(and(eq(siteSurveys.publicKey, d.hidden.gw), eq(siteSurveys.surveyId, survey.id))).limit(1);
    siteSurveyId = v?.id ?? null;
  }
  const via = siteSurveyId ? "site" : d.hidden.gk ? "email" : "link";
  try {
    await db.transaction(async (tx) => {
      const id = newId("psa");
      await tx.insert(pampasSurveyAnswers).values({
        id,
        surveyId: survey.id,
        responseId: d.response_id,
        pampasVersion: d.pampas_form.version,
        submittedAt: new Date(d.submitted_at),
        receivedAt: now,
        answers,
        score: scored?.score ?? null,
        band: scored?.band ?? null,
        via,
        siteSurveyId,
        contactId: "contactId" in join ? join.contactId : null,
        joinedHow: "contactId" in join ? join.how : null,
        notJoined: "notJoined" in join ? join.notJoined : null,
      });
      await tx.update(surveys).set({ pampasLastAt: now }).where(eq(surveys.id, survey.id));
      if ("contactId" in join) {
        const { keepFieldsOf } = await import("./pampas-answers");
        await keepFieldsOf(tx, survey, join.contactId, answers);
        await recordPampasAnswer(tx, { id, surveyId: survey.id, contactId: join.contactId, band: scored?.band ?? null, submittedAt: new Date(d.submitted_at) });
      }
    });
  } catch (err) {
    // Two deliveries of one response at once: the second meets the unique pair, and is the repeat it is.
    if (isUniqueViolation(err)) return { status: 200, body: { state: "done", joined: "contactId" in join, repeat: true } };
    throw err;
  }
  return { status: 200, body: { state: "done", joined: "contactId" in join, repeat: false } };
}
