import { answers, refuse, type SuiteAnswer } from "@codefox/shared/suite/door.ts";
import * as m from "@codefox/shared/suite/fennec-growth-messages.ts";
import { db } from "@/db/client";
import { keepEvent } from "../events";
import { leadFromGrowthMention, noteFromGrowthMention } from "./mention";
import { leadFromGrowthPerson } from "./person-lead";
import { handSequencesToGrowth, sequencesForGrowth } from "./sequences";
import { allowEmailForGrowth, companiesForGrowth, contactsForGrowth, dealsForGrowth, unsubscribeForGrowth } from "./service";

/** A page, or the refusal of a cursor Fennec did not write. */
const page = <T extends object>(answer: T | { error: string }): T | Response => ("error" in answer ? refuse(answer.error as string, 400) : (answer as T));

export const growthAnswers: SuiteAnswer[] = [
  answers(m.contactsChanged, async (ask) => page(await contactsForGrowth(db, ask))),
  answers(m.companiesChanged, async (ask) => page(await companiesForGrowth(db, ask))),
  answers(m.dealsChanged, async (ask) => page(await dealsForGrowth(db, ask))),
  answers(m.contactRefuseEmail, (ask) => unsubscribeForGrowth(db, ask)),
  answers(m.contactAllowEmail, (ask) => allowEmailForGrowth(db, ask)),
  answers(m.leadFromMention, (ask) => leadFromGrowthMention(db, ask)),
  answers(m.leadFromPerson, (ask) => leadFromGrowthPerson(db, ask)),
  answers(m.contactNote, async (ask) => (await noteFromGrowthMention(db, ask)) ?? refuse("contact_not_found", 404)),
  answers(m.sequencesRead, () => sequencesForGrowth(db)),
  answers(m.sequencesHandOver, ({ actorEmail }) => handSequencesToGrowth(db, actorEmail)),
  answers(m.timelineTell, (batch) => keepEvent("growth", `batch:${batch.batchId}`, batch)),
];
