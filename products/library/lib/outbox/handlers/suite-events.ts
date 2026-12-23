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
