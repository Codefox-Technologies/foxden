/**
 * Library's suite events in the delivery lane: every 15 seconds, what is waiting in `suite_event_outbox` goes to
 * Foxden Admin (lib/suite-events/producer.ts). Without Admin the task reads nothing.
 */
import { flushSuiteEvents } from "@/lib/suite-events/producer";
import type { DeliveryHandlers } from "../jobs";

export const jobs: DeliveryHandlers["jobs"] = {};

export const periodic: DeliveryHandlers["periodic"] = [
  {
    name: "suite-events",
    everyMs: 15_000,
    run: async (db) => {
      await flushSuiteEvents(db);
    },
  },
];
