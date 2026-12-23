import { randomBytes } from "node:crypto";
import type { SUITE_EVENT_CATALOGUE, SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { emitSuiteEventVia } from "@codefox/shared/contracts/suite-events-emit.ts";
import type { z } from "zod/v4";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";

type Entry<T extends SuiteEventType> = (typeof SUITE_EVENT_CATALOGUE)[T];

export function suiteEventsConfig(): { origin: string; secret: string } | null {
  const c = config();
  return c.CODEFOX_AUTH_ORIGIN && c.CODEFOX_AUTH_FEED_SECRET ? { origin: c.CODEFOX_AUTH_ORIGIN, secret: c.CODEFOX_AUTH_FEED_SECRET } : null;
}

/**
 * Uses the caller's handle, so it commits or rolls back with the change it reports. A payload the catalogue refuses
 * is logged and dropped, so an event never fails its change.
 */
export async function emitSuiteEvent<T extends SuiteEventType>(tx: Database, input: {
  type: T; eventId: string; subject: z.input<Entry<T>["subject"]>; data: z.input<Entry<T>["data"]>;
}): Promise<boolean> {
  return emitSuiteEventVia(
    {
      enabled: () => !!suiteEventsConfig(),
      newEventId: () => `cev_${randomBytes(12).toString("hex")}`,
      orgId: null,
      insert: async (event) => (await tx.insert(suiteEventOutbox).values({ id: event.id, event }).onConflictDoNothing().returning({ id: suiteEventOutbox.id })).length > 0,
    },
    { type: input.type, subject: input.subject, data: input.data, eventId: input.eventId },
  );
}
