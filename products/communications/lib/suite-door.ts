import { answers, type SuiteDoorOptions } from "@codefox/shared/suite/door.ts";
import { conversationsOfPeople } from "@codefox/shared/suite/app-messages.ts";
import { doorEnded, doorHolds, doorOpen } from "@codefox/shared/suite/client-door-messages.ts";
import { conversationHandOver, conversationOpenWith, whatsAppSend, whatsAppTemplates } from "@codefox/shared/suite/growth-messages.ts";
import { endedAtDoor, heldForClient, libraryDoorSecret, openForClient } from "@/lib/client-door";
import { fennecPeer } from "@/lib/config";
import { growthPeer } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { supportForFennec } from "@/lib/fennec-support";
import { handOverFromGrowth, supportTalkingTo } from "@/lib/growth/handover";
import { sendForGrowth, templatesForGrowth } from "@/lib/growth/whatsapp";
import { graphBackend } from "@/lib/whatsapp/graph";
import { workPeers } from "@/lib/work/service";

/** What Culpeo answers the other apps. */
export const peers: Pick<SuiteDoorOptions, "secretOf" | "answers"> = {
  secretOf: (app) => {
    if (app === "fennec") return fennecPeer()?.secret;
    if (app === "library") return libraryDoorSecret();
    if (app === "growth") return growthPeer()?.secret;
    if (app === "sechura") return workPeers.secretOf(app);
    return null;
  },
  answers: [
    answers(conversationsOfPeople, ({ reader, emails, since }) => supportForFennec(getDatabase(), reader, emails, undefined, since)),
    answers(doorHolds, (ask) => heldForClient(getDatabase(), ask)),
    answers(doorOpen, (ask) => openForClient(getDatabase(), ask)),
    answers(doorEnded, (ask) => endedAtDoor(getDatabase(), ask)),
    answers(conversationHandOver, (ask) => handOverFromGrowth(getDatabase(), ask)),
    answers(conversationOpenWith, ({ email }) => supportTalkingTo(getDatabase(), email)),
    answers(whatsAppSend, (ask) => sendForGrowth(getDatabase(), ask)),
    answers(whatsAppTemplates, () => templatesForGrowth(getDatabase(), graphBackend())),
    ...workPeers.answers,
  ],
};
