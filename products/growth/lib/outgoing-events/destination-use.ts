import { inArray } from "drizzle-orm";
import { destinationEvents } from "@/lib/db/schema";
import type { DestinationUser } from "@/lib/destinations/users";
import { EVENT_TYPES } from "./catalogue";
import { EVENTS_COPY, EVENT_WORDS } from "./words";

const NAMED = 3;

/** Removing a destination simply ends its events, so nothing refuses it. */
export const outgoingEventsDestinationUse: DestinationUser = {
  usedBy: async (dbx, destinationIds) => {
    if (destinationIds.length === 0) return [];
    const rows = await dbx.select({ destinationId: destinationEvents.destinationId, type: destinationEvents.eventType }).from(destinationEvents).where(inArray(destinationEvents.destinationId, [...destinationIds]));
    const by = new Map<string, string[]>();
    for (const r of rows) if ((EVENT_TYPES as readonly string[]).includes(r.type)) by.set(r.destinationId, [...(by.get(r.destinationId) ?? []), r.type]);
    return [...by].map(([destinationId, types]) => {
      const ordered = EVENT_TYPES.filter((t) => types.includes(t));
      const label = ordered.length > NAMED ? EVENTS_COPY.usedByMany(ordered.length) : EVENTS_COPY.usedBy(ordered.map((t) => EVENT_WORDS[t]!.label));
      return { destinationId, label, href: `/settings/connections/${destinationId}#events` };
    });
  },
  removeRefusal: async () => null,
};
