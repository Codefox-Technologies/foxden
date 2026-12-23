import { answers, refuse, type SuiteDoorOptions } from "@codefox/shared/suite/door.ts";
import * as m from "@codefox/shared/suite/growth-messages.ts";
import { readCulpeoWhatsAppEvent } from "@codefox/shared/contracts/growth-culpeo.ts";
import { capePeer, culpeoPeer, fennecPeer, practiceFennec } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { pampasSurveysList, receivePampasSurveyAnswer, receivePampasSurveyPair } from "@/lib/feedback/pampas-surveys";
import { personForFennec } from "@/lib/fennec/person";
import { recordForFennec } from "@/lib/fennec/record";
import { pampasForms, pampasSecret, receivePampasSignup } from "@/lib/forms/pampas";
import { enrolmentStillIn } from "@/lib/outbound/engine/cape";
import { culpeoEvent, whatsAppStepStillOn } from "@/lib/outbound/engine/whatsapp";
import { addFromFennec, enterFromFennec, stopFromFennec } from "@/lib/outbound/handover";

const now = () => new Date().toISOString();
const said = <T>(answer: { status: number; body: unknown }): T | Response => (answer.status === 200 ? (answer.body as T) : Response.json(answer.body, { status: answer.status }));

export const peers: Pick<SuiteDoorOptions, "secretOf" | "answers"> = {
  secretOf: (app) => {
    if (app === "cape") return capePeer()?.secret;
    if (app === "communications") return culpeoPeer()?.secret;
    if (app === "pampas") return pampasSecret();
    // The practice Fennec lives in this process and never calls in.
    if (app === "fennec") return practiceFennec() ? null : fennecPeer()?.secret;
    return null;
  },
  answers: [
    answers(m.enrolmentActive, async ({ ref }) => ({ active: await enrolmentStillIn(getDb(), ref), at: now() })),
    answers(m.stepActive, async ({ ref }) => ({ active: await whatsAppStepStillOn(getDb(), ref), at: now() })),
    answers(m.whatsAppHeard, async (event) => {
      const read = readCulpeoWhatsAppEvent(event);
      if (read.state === "invalid") return refuse("bad_body", 400);
      // A kind only a newer Culpeo knows is heard and acted on by nothing.
      return { accepted: true as const, replay: read.state === "unknown" || (await culpeoEvent(getDb(), read.event)) === "ignored" };
    }),
    // A 409 until Swift has read the person or the sequence from Fennec: Fennec's outbox tries again.
    answers(m.sequenceEnrol, async (ask) => {
      const done = await enterFromFennec(getDb(), ask);
      return "notYet" in done ? refuse("not_yet", 409) : done;
    }),
    answers(m.sequenceStop, (ask) => stopFromFennec(getDb(), ask)),
    answers(m.sequenceAdd, (ask) => addFromFennec(getDb(), ask)),
    answers(m.marketingOfPerson, (ask) => personForFennec(getDb(), ask)),
    answers(m.marketingOfRecord, (ask) => recordForFennec(getDb(), ask)),
    answers(m.signUpForms, () => pampasForms(getDb())),
    answers(m.signUpTake, async (body) => said(await receivePampasSignup(getDb(), JSON.stringify(body)))),
    answers(m.surveysRead, () => pampasSurveysList(getDb())),
    answers(m.surveyPair, async (body) => said(await receivePampasSurveyPair(getDb(), JSON.stringify(body)))),
    answers(m.surveyAnswer, async (body) => said(await receivePampasSurveyAnswer(getDb(), JSON.stringify(body)))),
  ],
};
