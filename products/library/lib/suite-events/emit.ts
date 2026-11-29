/**
 * Library's suite events (0104; the catalogue is packages/shared/src/contracts/suite-events.ts): one row in
 * `suite_event_outbox`, written with the caller's own handle so it commits or rolls back with the act it describes.
 * Nothing is written while Admin is not connected. A payload the catalogue refuses is logged and dropped, never thrown:
 * an event never fails the change it is about. `orgId` is the organisation the act happened in.
 */
import type { SUITE_EVENT_CATALOGUE, SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { emitSuiteEventVia } from "@codefox/shared/contracts/suite-events-emit.ts";
import type { z } from "zod/v4";
import type { DbOrTx } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { suiteEventsConfig } from "./config";

type Entry<T extends SuiteEventType> = (typeof SUITE_EVENT_CATALOGUE)[T];

export async function emitSuiteEvent<T extends SuiteEventType>(
  tx: DbOrTx,
  input: { organisationId: string; type: T; subject: z.input<Entry<T>["subject"]>; data: z.input<Entry<T>["data"]> },
): Promise<void> {
  const { organisationId, ...event } = input;
  await emitSuiteEventVia(
    {
      enabled: () => Boolean(suiteEventsConfig()),
      newEventId: () => newId("soe"),
      orgId: organisationId,
      insert: async (e) => {
        await tx.insert(suiteEventOutbox).values({ id: e.id, event: e });
      },
    },
    event,
  );
}
