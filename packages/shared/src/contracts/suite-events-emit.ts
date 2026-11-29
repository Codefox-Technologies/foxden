/**
 * The producer's write: one suite event, appended to the product's own outbox.
 *
 * Every product that emits (Fennec, Corsac, Arctic) did the same three things:
 * stand down when Admin is not connected, build the event against the catalogue
 * (a payload the catalogue refuses is logged and dropped, never thrown, because
 * an event must not fail the change it describes), and insert the row with the
 * caller's own handle so it commits or rolls back with the domain write. What
 * differs is the table and the driver, so that is the port: the product passes
 * `insert`, this holds no table.
 *
 * A failed insert is not caught here. The handle is the domain write's own
 * transaction, which a failed statement has already aborted.
 */

import { buildSuiteEvent, type SuiteEvent, type SuiteEventType } from "./suite-events.ts";

type BuildArgs<T extends SuiteEventType> = Parameters<typeof buildSuiteEvent<T>>[0];

export interface SuiteEventEmitPort {
  /** False while Codefox Admin is not connected: nothing is written, the table never grows. */
  enabled(): boolean;
  /** A fresh event id, used when the caller names none. */
  newEventId(): string;
  /** The tenant, as the product knows it; a thunk when it must be loaded lazily. Null for a single-tenant install. */
  orgId: string | null | (() => string | null | Promise<string | null>);
  /**
   * Write the row with the caller's handle. Its row id is the product's choice
   * (Fennec and Corsac reuse `event.id`). Return false when nothing was written
   * (Arctic's unique event id); any other result counts as written.
   */
  insert(event: SuiteEvent): Promise<boolean | void>;
  /** Defaults to `console.error`, read at call time. */
  log?: (message: string) => void;
}

export interface SuiteEventEmitInput<T extends SuiteEventType> {
  type: T;
  subject: BuildArgs<T>["subject"];
  data: BuildArgs<T>["data"];
  /** A stable id for a transition that can run twice; the outbox's unique index then makes the repeat a no-op. */
  eventId?: string;
}

/** Returns true when a row was written. */
export async function emitSuiteEventVia<T extends SuiteEventType>(
  port: SuiteEventEmitPort,
  input: SuiteEventEmitInput<T>,
): Promise<boolean> {
  if (!port.enabled()) return false;
  let event: SuiteEvent;
  try {
    const orgId = typeof port.orgId === "function" ? await port.orgId() : port.orgId;
    event = buildSuiteEvent({
      id: input.eventId ?? port.newEventId(),
      type: input.type,
      orgId,
      subject: input.subject,
      data: input.data,
    } as BuildArgs<T>);
  } catch (err) {
    const log = port.log ?? ((m: string) => console.error(m));
    log(`[suite-events] dropped ${input.type}: ${err instanceof Error ? err.message : "invalid event"}`);
    return false;
  }
  return (await port.insert(event)) !== false;
}
