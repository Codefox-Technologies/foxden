import { randomUUID } from "node:crypto";
import type { SUITE_EVENT_CATALOGUE, SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { emitSuiteEventVia } from "@codefox/shared/contracts/suite-events-emit.ts";
import type { z } from "zod/v4";
import { adminConnected } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";

type Entry<T extends SuiteEventType> = (typeof SUITE_EVENT_CATALOGUE)[T];

/**
 * One suite event, written with the caller's own handle so it commits or rolls back with the act it describes.
 * Nothing is written while Foxden Admin is not connected. A payload the catalogue refuses is logged and dropped,
 * never thrown: an event never fails the act it is about. `ref` is the act's own reference: the same act asked twice
 * writes one row.
 */
export async function emitSuiteEvent<T extends SuiteEventType>(
  tx: DbOrTx,
  input: { ref: string; type: T; subject: z.input<Entry<T>["subject"]>; data: z.input<Entry<T>["data"]> },
): Promise<boolean> {
  const { ref, ...event } = input;
  return emitSuiteEventVia(
    {
      enabled: () => adminConnected(),
      newEventId: () => randomUUID(),
      orgId: null,
      insert: async (e) => (await tx.insert(suiteEventOutbox).values({ id: e.id, event: e }).onConflictDoNothing().returning({ id: suiteEventOutbox.id })).length > 0,
    },
    { ...event, eventId: `growth-${ref.replace(/[^A-Za-z0-9_-]/g, "-")}`.slice(0, 64) },
  );
}
