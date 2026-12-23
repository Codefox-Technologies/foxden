import { randomBytes } from "node:crypto";
import type { SUITE_EVENT_CATALOGUE, SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { emitSuiteEventVia } from "@codefox/shared/contracts/suite-events-emit.ts";
import type { z } from "zod/v4";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema/suite-events";

type Entry<T extends SuiteEventType> = (typeof SUITE_EVENT_CATALOGUE)[T];

/** Null when this box has no Foxden Admin: nothing is written and nothing is flushed. */
export function suiteEventsConfig(e: Env = env()): { origin: string; secret: string } | null {
  return e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET ? { origin: e.CODEFOX_AUTH_ORIGIN, secret: e.CODEFOX_AUTH_FEED_SECRET } : null;
}

/**
 * `eventId` must be derived from what happened, so a repeat writes nothing. A payload the catalogue refuses is logged
 * and dropped.
 */
export async function emitSuiteEvent<T extends SuiteEventType>(tx: DbOrTx, input: {
  type: T; eventId: string; orgId: string | null; subject: z.input<Entry<T>["subject"]>; data: z.input<Entry<T>["data"]>;
}): Promise<boolean> {
  return emitSuiteEventVia(
    {
      enabled: () => !!suiteEventsConfig(),
      newEventId: () => `soe_${randomBytes(12).toString("hex")}`,
      orgId: input.orgId,
      insert: async event => (await tx.insert(suiteEventOutbox).values({ id: event.id, event }).onConflictDoNothing().returning({ id: suiteEventOutbox.id })).length > 0,
    },
    { type: input.type, subject: input.subject, data: input.data, eventId: input.eventId },
  );
}
