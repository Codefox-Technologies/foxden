import { answers, type SuiteDoorOptions } from "@codefox/shared/suite/door.ts";
import { doorHolds, doorOpen } from "@codefox/shared/suite/client-door-messages.ts";
import { formMake, formOrigins } from "@codefox/shared/suite/growth-messages.ts";
import { boardFormMake, boardForms } from "@codefox/shared/suite/sechura-messages.ts";
import { heldForClient, libraryDoorSecret, openForClient } from "@/lib/recipients/client-door";
import { env } from "@/lib/config/env";
import { sechuraPeer } from "@/lib/destinations/sechura";
import { refusal } from "@/lib/growth/door";
import { FormInvalid, makeGrowthForm } from "@/lib/growth/form";
import { setGrowthOrigins } from "@/lib/growth/state";
import { BoardFormInvalid, formsOfBoard, makeBoardForm } from "@/lib/sechura/doors";

/** What Pampas answers the other apps. */
export const peers: Pick<SuiteDoorOptions, "secretOf" | "answers"> = {
  secretOf: (app) => {
    if (app === "library") return libraryDoorSecret();
    if (app === "growth") return env().GROWTH_PAMPAS_SECRET;
    if (app === "sechura") return sechuraPeer()?.secret;
    return null;
  },
  answers: [
    answers(doorHolds, heldForClient),
    answers(doorOpen, openForClient),
    answers(formMake, async (ask) => {
      try {
        return await makeGrowthForm(ask);
      } catch (e) {
        if (e instanceof FormInvalid) return refusal("bad_request", `The form cannot be made: ${e.code}.`, 422);
        throw e;
      }
    }),
    answers(formOrigins, async (ask) =>
      (await setGrowthOrigins(ask.growth_form_key, ask.origins)) ? { state: "done" as const } : refusal("unknown_form", "No form was made for this Growth form."),
    ),
    answers(boardForms, (ask) => formsOfBoard(ask)),
    answers(boardFormMake, async (ask) => {
      try {
        return await makeBoardForm(ask);
      } catch (e) {
        if (e instanceof BoardFormInvalid) return Response.json({ error: "bad_request" }, { status: 422 });
        throw e;
      }
    }),
  ],
};
