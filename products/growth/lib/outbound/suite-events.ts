import { inArray, sql } from "drizzle-orm";
import { capePeer, fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { enrolments } from "@/lib/db/schema";
import type { SuiteEventHandler } from "@/lib/suite-events/handlers";
import { arcticPeer, bookingChanged, meetingBooked } from "./arctic";
import { dealMoved } from "./deals";
import { callWrapped } from "./engine/cape";

/**
 * Ids only. A booking's `ref` is Growth's own, signed over the enrolment: one this server did not sign stops nobody.
 * Each event is taken while its link is on, and asked for only while something needs it.
 */
export const outboundSuiteEventHandlers: readonly SuiteEventHandler[] = [
  {
    type: "arctic.meeting.booked",
    on: (e) => arcticPeer(e) !== null,
    wanted: async (_dbx, e) => arcticPeer(e) !== null,
    handle: async (event) => ((await meetingBooked(getDb(), event)) === "ignored" ? { ignored: true } : { queued: true }),
  },
  // An Admin from before these types refuses the ask; `tellAdmin` then asks again without them
  // (`LATER_SUBSCRIBER_TYPES`).
  ...(["moved", "cancelled"] as const).map(
    (change): SuiteEventHandler => ({
      type: `arctic.meeting.${change}`,
      on: (e) => arcticPeer(e) !== null,
      wanted: async (_dbx, e) => arcticPeer(e) !== null,
      handle: async (event) => ((await bookingChanged(getDb(), event, change)) === "ignored" ? { ignored: true } : { queued: true }),
    }),
  ),
  {
    type: "cape.call.wrapped",
    on: (e) => capePeer(e) !== null,
    wanted: async (dbx) => {
      const [row] = (await dbx.execute(sql`SELECT 1 FROM sequences s JOIN sequence_versions v ON v.sequence_id = s.id
        WHERE s.state <> 'archived' AND v.state IN ('live', 'draft', 'waiting') AND jsonb_path_exists(v.definition, '$.steps[*] ? (@.kind == "call")') LIMIT 1`)) as unknown as unknown[];
      return Boolean(row);
    },
    handle: async (event) => ((await callWrapped(getDb(), event)) === "ignored" ? { ignored: true } : { queued: true }),
  },
  {
    type: "fennec.deal.stage_changed",
    on: (e) => fennecPeer(e) !== null,
    wanted: async (dbx) => {
      const [row] = await dbx.select({ id: enrolments.id }).from(enrolments).where(inArray(enrolments.state, ["waiting", "active", "paused"])).limit(1);
      return Boolean(row);
    },
    handle: async (event) => {
      const subject = event.subject as { dealId?: string };
      const data = event.data as { toStageId?: string };
      if (!subject.dealId || !data.toStageId) return { ignored: true };
      const at = new Date(event.occurredAt);
      const stopped = await getDb().transaction((tx) => dealMoved(tx, subject.dealId!, data.toStageId!, Number.isNaN(at.getTime()) ? new Date() : at));
      return stopped > 0 ? { queued: true } : { ignored: true };
    },
  },
];
