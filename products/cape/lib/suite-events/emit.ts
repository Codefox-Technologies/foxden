import { randomBytes } from "node:crypto";
import type { SUITE_EVENT_CATALOGUE, SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { emitSuiteEventVia } from "@codefox/shared/contracts/suite-events-emit.ts";
import type { z } from "zod/v4";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema/suite-events";

type Entry<T extends SuiteEventType> = (typeof SUITE_EVENT_CATALOGUE)[T];

/**
 * Where the suite event feed goes, or null when this box has no Codefox Admin: the pair Cape's access feed, MCP audit
 * rail and AI gateway already use (`CODEFOX_AUTH_ORIGIN` and `CODEFOX_AUTH_FEED_SECRET`). Null: nothing is written and
 * nothing is flushed.
 */
export function suiteEventsConfig(e: Env = env()): { origin: string; secret: string } | null {
  return e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET ? { origin: e.CODEFOX_AUTH_ORIGIN, secret: e.CODEFOX_AUTH_FEED_SECRET } : null;
}

/**
 * One suite event into the outbox, with the caller's handle, so it commits or rolls back with the decision it reports
 * A no-op without Admin; a payload the catalogue refuses is logged and dropped (the shared
 * helper's rule). `eventId` is always the caller's, derived from what happened, so a repeat writes nothing. Answers
 * whether a row was written.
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
