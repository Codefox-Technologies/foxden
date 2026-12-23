import { answers, refuse, type SuiteDoorOptions } from "@codefox/shared/suite/door.ts";
import { doorEnded, doorHolds, doorOpen } from "@codefox/shared/suite/client-door-messages.ts";
import * as m from "@codefox/shared/suite/sechura-messages.ts";
import { env } from "@/lib/config/env";
import { clientWork, dealWork, deliveredWork } from "@/lib/fennec/work";
import { boardFor, boardsFor } from "@/lib/pampas/boards";
import { pampasPeer } from "@/lib/pampas/peer";
import { noteOnResponse, recordFromResponse } from "@/lib/pampas/records";
import { endedAtDoor, heldForClient, libraryDoorSecret, openForClient } from "@/lib/portal/client-door";
import { workPeers } from "@/lib/suite/work-door";

export const peers: Pick<SuiteDoorOptions, "secretOf" | "answers"> = {
  secretOf: (app) => {
    if (app === "fennec") return env().SECHURA_FENNEC_SECRET;
    if (app === "pampas") return pampasPeer()?.secret;
    if (app === "library") return libraryDoorSecret();
    return workPeers.secretOf(app);
  },
  answers: [
    answers(m.workOfCompany, (ask) => clientWork(ask, env().BASE_URL)),
    answers(m.workOfDeal, (ask) => dealWork(ask, env().BASE_URL)),
    answers(m.workDelivered, (ask) => deliveredWork(ask, env().BASE_URL)),
    answers(m.boardsRead, ({ viewerEmail }) => boardsFor(viewerEmail)),
    answers(m.boardRead, (ask) => boardFor(ask, env().BASE_URL)),
    answers(m.recordMake, async (ask) => {
      const made = await recordFromResponse(ask, { peer: pampasPeer()!, base: env().BASE_URL });
      return made.ok ? made.answer : refuse(made.error, made.status);
    }),
    answers(m.recordNote, (ask) => noteOnResponse(ask)),
    answers(doorHolds, heldForClient),
    answers(doorOpen, openForClient),
    answers(doorEnded, endedAtDoor),
    ...workPeers.answers,
  ],
};
