import type { DbOrTx } from "@/lib/db/client";
import { chosenFor, emitGrowthEvent } from "./emit";
import { contactsFor } from "./people";

/**
 * The score, never what they wrote; never a testimonial's words or their name; never a request the guide's trap
 * caught.
 */

const personOf = async (tx: DbOrTx, contactId: string) => (await contactsFor(tx, [contactId])).get(contactId) ?? { id: contactId, email: null };

export async function surveyAnswered(
  tx: DbOrTx,
  a: { answerId: string; contactId: string; survey: { id: string; name: string; kind: "recommend" | "rating"; scaleMax: number }; score: number; now: Date },
): Promise<void> {
  if ((await chosenFor(tx, ["growth.survey.answered"])).length === 0) return;
  await emitGrowthEvent(tx, "growth.survey.answered", {
    ref: `ans:${a.answerId}`,
    contact: await personOf(tx, a.contactId),
    subject: { survey_id: a.survey.id, answer_id: a.answerId },
    data: { survey_name: a.survey.name, kind: a.survey.kind, score: a.score, out_of: a.survey.scaleMax },
    now: a.now,
  });
}

export async function testimonialAgreed(tx: DbOrTx, testimonialId: string, via: "link" | "survey" | "corsac", now: Date = new Date()): Promise<void> {
  await emitGrowthEvent(tx, "growth.testimonial.agreed", { ref: `tsm:${testimonialId}`, subject: { testimonial_id: testimonialId }, data: { via }, now });
}

export async function guideRequested(tx: DbOrTx, g: { requestId: string; contactId: string; guide: { id: string; name: string }; now: Date }): Promise<void> {
  if ((await chosenFor(tx, ["growth.guide.requested"])).length === 0) return;
  await emitGrowthEvent(tx, "growth.guide.requested", {
    ref: `grq:${g.requestId}`,
    contact: await personOf(tx, g.contactId),
    subject: { guide_id: g.guide.id, request_id: g.requestId },
    data: { guide_name: g.guide.name },
    now: g.now,
  });
}
