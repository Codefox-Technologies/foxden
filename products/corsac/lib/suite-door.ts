import { answers, refuse, type SuiteDoorOptions } from "@codefox/shared/suite/door.ts";
import { deliveryDecide } from "@codefox/shared/suite/app-messages.ts";
import { doorHolds, doorOpen } from "@codefox/shared/suite/client-door-messages.ts";
import { libraryCorsacSecret } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { heldForClient, openForClient } from "@/lib/documents/client-door";
import { decideLibraryDelivery, firstSighting } from "@/lib/library/delivery";
import { instanceOrgId } from "@/lib/suite/notify";

export const peers: Pick<SuiteDoorOptions, "secretOf" | "answers"> = {
  secretOf: (app) => (app === "library" ? libraryCorsacSecret() : null),
  answers: [
    answers(deliveryDecide, async (ask) => {
      if (ask.orgId !== instanceOrgId()) return refuse("unknown_org", 403);
      if (!(await firstSighting(db, ask.id))) return refuse("stale_request", 401);
      return decideLibraryDelivery(db, ask.delivery);
    }),
    answers(doorHolds, (ask) => heldForClient(db, ask)),
    answers(doorOpen, (ask) => openForClient(db, ask)),
  ],
};
