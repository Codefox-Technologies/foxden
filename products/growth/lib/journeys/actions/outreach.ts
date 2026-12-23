import { addFromJourney } from "@/lib/outbound/enrol";
import type { OutreachStep } from "../definition";
import { plainNames, triggerWords } from "../words";
import type { ActionModule } from "./index";

/**
 * The sequence's own rules and daily limit apply (`addFromJourney`); with "Rules and journeys" off on its Start, they
 * wait for a person. The frequency cap neither counts nor waits.
 */
export const outreachAction: ActionModule<OutreachStep> = {
  async run(tx, e, step, ctx) {
    if (!step.sequence_id) return { outcome: "skipped", detail: "no_sequence" };
    const reason = step.reason.trim() || triggerWords(ctx.def.trigger, plainNames(ctx.def));
    return addFromJourney(tx, { sequenceId: step.sequence_id, contactId: e.contactId, journeyId: ctx.journey.id, versionId: e.versionId, reason, now: ctx.now });
  },
};
