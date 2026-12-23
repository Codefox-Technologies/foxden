import { answers, refuse, type SuiteDoorOptions } from "@codefox/shared/suite/door.ts";
import { clientFile, documentFile, meetingFile } from "@codefox/shared/suite/app-messages.ts";
import { doorLetIn, doorRead, doorShutOut } from "@codefox/shared/suite/client-door-messages.ts";
import { pageStart, pageTimes } from "@codefox/shared/suite/library-messages.ts";
import { filedForPush } from "@/lib/brain/listen/filed";
import { receiveArctic } from "@/lib/brain/listen/receive";
import { arcticSecret, fennecPeer, filesSecret, filingPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { doorOf, letIn, shutOut } from "@/lib/door/people";
import { receiveFennec } from "@/lib/integrations/fennec/receive";
import { receiveFiling } from "@/lib/integrations/suite/filing";
import { pageTimesOf } from "@/lib/suite/read";
import { startPage } from "@/lib/suite/start-page";

/** What Library answers the other apps. */
export const peers: Pick<SuiteDoorOptions, "secretOf" | "answers" | "maxBytes"> = {
  // A meeting comes with its whole transcript.
  maxBytes: 2_000_000,
  secretOf: (app) => {
    if (app === "recall") return arcticSecret();
    if (app === "fennec") return fennecPeer()?.secret;
    if (app === "corsac") return filingPeer("corsac")?.secret;
    // The one secret the two share: the one its files are kept here with.
    if (app === "communications") return filesSecret(app);
    return null;
  },
  answers: [
    answers(pageTimes, async ({ ids }) => ({ pages: await pageTimesOf(getDb(), ids) })),
    answers(pageStart, (ask, from) => startPage(getDb(), from, ask)),
    answers(meetingFile, async (meeting) => {
      const received = await receiveArctic(getDb(), meeting);
      if (!received.ok) return refuse(received.error, received.status);
      const filed = await filedForPush(getDb(), meeting, received.outcome);
      return { outcome: received.outcome, ...(filed ? { filed } : {}) };
    }),
    answers(documentFile, async (document, from) => {
      // An app files only as itself.
      if ((document as { source?: unknown } | null)?.source !== from) return refuse("invalid_body", 400);
      const received = await receiveFiling(getDb(), document);
      return received.ok ? received.answer : refuse(received.error, received.status);
    }),
    answers(clientFile, async (event) => {
      const received = await receiveFennec(getDb(), event);
      return received.ok ? received.answer : refuse(received.error, received.status);
    }),
    answers(doorRead, async (ask) => (await doorOf(getDb(), ask)) ?? refuse("unknown_org", 403)),
    answers(doorLetIn, async (ask) => (await letIn(getDb(), ask)) ?? refuse("unknown_org", 403)),
    answers(doorShutOut, async (ask) => (await shutOut(getDb(), ask)) ?? refuse("unknown_org", 403)),
  ],
};
