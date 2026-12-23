import type { SuiteEvent, SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import type { Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { bookingSuiteEventHandlers } from "@/lib/booking/suite-events";
import { outboundSuiteEventHandlers } from "@/lib/outbound/suite-events";
import { studioSuiteEventHandlers } from "@/lib/studio/suite-events";

/**
 * What Growth does with the suite events Foxden Admin's router delivers; `app/api/suite/events/route.ts` checks the
 * signature before any handler sees one. The door is open while some handler is on. Two areas may take one type: the
 * door hands the event to each.
 */
export interface SuiteEventHandler {
  type: SuiteEventType;
  /** Whether this server takes the type at all. */
  on(e: Env): boolean;
  /** Whether Growth asks Admin for the type now. */
  wanted(dbx: DbOrTx, e: Env): Promise<boolean>;
  /** Its signature is checked and the event read before it comes here. */
  handle(event: SuiteEvent): Promise<{ queued: true } | { ignored: true }>;
}

export const SUITE_EVENT_HANDLERS: Readonly<Record<"studio" | "outbound" | "booking", readonly SuiteEventHandler[]>> = {
  studio: studioSuiteEventHandlers,
  outbound: outboundSuiteEventHandlers,
  booking: bookingSuiteEventHandlers,
};

export function handlersOn(e: Env): SuiteEventHandler[] {
  return Object.values(SUITE_EVENT_HANDLERS)
    .flat()
    .filter((h) => h.on(e));
}
