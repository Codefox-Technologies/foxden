import { answers, type SuiteDoorOptions } from "@codefox/shared/suite/door.ts";
import { callFollowUps, callRead } from "@codefox/shared/suite/app-messages.ts";
import { callFacts, callListPut } from "@codefox/shared/suite/growth-messages.ts";
import { logAccess } from "@/lib/admin/access-log";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { followUpsForFennec } from "@/lib/fennec/follow-ups";
import { growthCallList } from "@/lib/integrations/growth/call-list";
import { growthCalls } from "@/lib/integrations/growth/calls";
import { callForLibrary } from "@/lib/library/call";

/** What Cape answers the other apps. */
export const peers: Pick<SuiteDoorOptions, "secretOf" | "answers"> = {
  secretOf: (app) => {
    if (app === "fennec") return env().CAPE_FENNEC_SECRET;
    if (app === "library") return env().LIBRARY_CAPE_SECRET;
    if (app === "growth") return env().GROWTH_CAPE_SECRET;
    return null;
  },
  answers: [
    answers(callFollowUps, async ({ callIds }) => ({ items: await followUpsForFennec(callIds) })),
    answers(callRead, async ({ orgId, callId }) => {
      const call = await callForLibrary(db, orgId, callId);
      await logAccess(db, { userId: null, app: "library", action: "library.call", subject: `call:${callId.slice(0, 120)}`, detail: { outcome: call ? "served" : "not_found" } });
      return call ? { found: true as const, call } : { found: false as const };
    }),
    answers(callListPut, (ask) => growthCallList(ask)),
    answers(callFacts, (ask) => growthCalls(ask)),
  ],
};
