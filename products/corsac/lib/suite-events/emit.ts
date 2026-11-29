import type { SUITE_EVENT_CATALOGUE, SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { emitSuiteEventVia } from "@codefox/shared/contracts/suite-events-emit.ts";
import type { z } from "zod/v4";
import type { DbOrTx } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { suiteEventsConfig } from "./config";

type Entry<T extends SuiteEventType> = (typeof SUITE_EVENT_CATALOGUE)[T];

/**
 * Write a suite event to the outbox, inside the caller's transaction, so it
 * commits or rolls back with the domain write it reports.
 *
 * - **A no-op unless Admin is connected** (`suiteEventsConfig`), so a box with
 *   no console never grows the table.
 * - **Never throws for a non-database reason.** A payload the catalogue refuses
 *   is a bug in the caller; it is logged (the type and the reason, never the
 *   payload) and the domain write goes on. A failed INSERT still throws: inside
 *   a transaction it has already aborted it.
 * - `orgId` is the instance's org: Corsac has no per-document tenancy column
 *   (see `instanceOrgId`).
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
      // Loaded here, not at the top: `lib/suite/notify` pulls in the database
      // client, which parses the environment on import, and `lib/ceremony/actions`
      // (which calls this) is imported by unit tests that have no database.
      orgId: async () => (await import("@/lib/suite/notify")).instanceOrgId(),
      insert: async (event) => {
        await tx.insert(suiteEventOutbox).values({ id: event.id, event });
      },
    },
    input,
  );
}
