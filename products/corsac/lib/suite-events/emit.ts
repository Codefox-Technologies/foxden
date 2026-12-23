import type { SUITE_EVENT_CATALOGUE, SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { emitSuiteEventVia } from "@codefox/shared/contracts/suite-events-emit.ts";
import type { z } from "zod/v4";
import type { DbOrTx } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { suiteEventsConfig } from "./config";

type Entry<T extends SuiteEventType> = (typeof SUITE_EVENT_CATALOGUE)[T];

/**
 * Inside the caller's transaction, so it commits or rolls back with the write it reports. A no-op unless Admin
 * is connected. A payload the catalogue refuses is logged (the type and the reason, never the payload) and the
 * write goes on; a failed INSERT still throws, because it has already aborted the transaction.
 */
export async function emitSuiteEvent<T extends SuiteEventType>(
  tx: DbOrTx,
  input: {
    type: T;
    subject: z.input<Entry<T>["subject"]>;
    data: z.input<Entry<T>["data"]>;
  },
): Promise<void> {
  await emitSuiteEventVia(
    {
      enabled: () => Boolean(suiteEventsConfig()),
      newEventId: () => newId("soe"),
      // Loaded here, not at the top: `lib/suite/notify` pulls in the database client, and unit tests with no
      // database import `lib/ceremony/actions`, which calls this.
      orgId: async () => (await import("@/lib/suite/notify")).instanceOrgId(),
      insert: async (event) => {
        await tx.insert(suiteEventOutbox).values({ id: event.id, event });
      },
    },
    input,
  );
}
