import { getDb } from "@/lib/db/client";
import { arcticPeer } from "@/lib/outbound/arctic";
import type { SuiteEventHandler } from "@/lib/suite-events/handlers";
import { linkBooked, linkBookingChanged } from "./booked";

export const bookingSuiteEventHandlers: readonly SuiteEventHandler[] = [
  {
    type: "arctic.meeting.booked",
    on: (e) => arcticPeer(e) !== null,
    wanted: async (_dbx, e) => arcticPeer(e) !== null,
    handle: async (event) => ((await linkBooked(getDb(), event)) === "ignored" ? { ignored: true } : { queued: true }),
  },
  ...(["moved", "cancelled"] as const).map(
    (change): SuiteEventHandler => ({
      type: `arctic.meeting.${change}`,
      on: (e) => arcticPeer(e) !== null,
      wanted: async (_dbx, e) => arcticPeer(e) !== null,
      handle: async (event) => ((await linkBookingChanged(getDb(), event, change)) === "ignored" ? { ignored: true } : { queued: true }),
    }),
  ),
];
