import { inArray, sql } from "drizzle-orm";
import { canManage } from "@/lib/auth/require";
import { stable } from "@/lib/campaigns/fingerprint";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import type { JourneyDefinition } from "@/lib/journeys/definition";
import { cohortCount } from "@/lib/journeys/conditions";
import { DEALS_COUNT, plainNames, triggerWords } from "@/lib/journeys/words";
import { dealCountsHidden } from "@/lib/journeys/check";
import type { OutwardSource, WaitingItem } from "../types";

export const journeySource: OutwardSource = {
  kind: "journey",
  async waiting(dbx: DbOrTx, viewer) {
    const decide = viewer.kind !== "agent" && canManage(viewer);
    const asks = (await dbx.execute(sql`
      SELECT j.id, j.name, j.started_at, v.ask_kind, v.asked_by, v.asked_at, v.ask_note, v.definition, lv.definition AS live_definition, u.name AS asker
      FROM journey_versions v JOIN journeys j ON j.id = v.journey_id LEFT JOIN journey_versions lv ON lv.id = j.live_version_id LEFT JOIN users u ON u.id = v.asked_by
      WHERE v.state = 'waiting' AND j.state <> 'archived'
      ORDER BY v.asked_at, j.id`)) as unknown as Array<{ id: string; name: string; started_at: string | null; ask_kind: "start" | "publish" | null; asked_by: string | null; asked_at: string | null; ask_note: string | null; definition: JourneyDefinition; live_definition: JourneyDefinition | null; asker: string | null }>;
    const askers = asks.map((a) => a.asked_by).filter((id): id is string => id !== null);
    const kinds = new Map(askers.length ? (await dbx.select({ id: users.id, kind: users.kind }).from(users).where(inArray(users.id, askers))).map((u) => [u.id, u.kind]) : []);
    const out: WaitingItem[] = [];
    for (const a of asks) {
      // Counted as the release card on its page does (`lib/journeys/check.ts`).
      const turnsOn = !a.started_at || !a.live_definition || stable(a.live_definition.trigger) !== stable(a.definition.trigger);
      // No count over a journey that reads Fennec's deals for a person who may not see revenue.
      const hidden = await dealCountsHidden(dbx, a.definition, viewer);
      const cohort = turnsOn && !hidden ? await cohortCount(dbx, a.id, a.definition, new Date()) : null;
      const words = triggerWords(a.definition.trigger, plainNames(a.definition));
      out.push({
        kind: "journey",
        id: a.id,
        title: a.name,
        detail: words,
        href: `/journeys/${a.id}`,
        asks: a.ask_kind === "publish" ? "Publish a change" : "Start",
        askedBy: a.asked_by ? { id: a.asked_by, name: a.asker ?? "An agent", agent: kinds.get(a.asked_by) === "agent" } : null,
        askedAt: a.asked_at ? new Date(a.asked_at) : new Date(),
        askedFor: null,
        note: a.ask_note,
        where: hidden ? `People enter as its trigger says. ${DEALS_COUNT}` : cohort === null ? "People enter as its trigger says, one at a time" : `${cohort === 1 ? "1 person would" : `${cohort.toLocaleString("en-GB")} people would`} enter at once, then more as they come to match`,
        decide,
        ...(cohort === null ? {} : { count: cohort }),
      });
    }
    const held = (await dbx.execute(sql`
      SELECT j.id, j.name, count(*)::int AS n, count(*) FILTER (WHERE e.held_by_tool)::int AS by_tool, min(e.entered_at) AS first,
        (v.definition -> 'entry' ->> 'daily_limit')::int AS daily_limit
      FROM journey_enrolments e JOIN journeys j ON j.id = e.journey_id LEFT JOIN journey_versions v ON v.id = j.live_version_id
      WHERE e.state = 'held' AND j.state <> 'archived'
      GROUP BY j.id, j.name, v.definition ORDER BY min(e.entered_at)`)) as unknown as Array<{ id: string; name: string; n: number; by_tool: number; first: string; daily_limit: number | null }>;
    for (const h of held) {
      const limit = `More than its daily limit${h.daily_limit ? ` of ${h.daily_limit.toLocaleString("en-GB")}` : ""} wanted in`;
      const tool = `${h.by_tool === h.n ? "A tool's change brought them in" : `A tool's change brought ${h.by_tool === 1 ? "1 of them" : `${h.by_tool.toLocaleString("en-GB")} of them`} in`}, so they wait while assistants wait for a person`;
      out.push({
        kind: "journey",
        id: `${h.id}:held`,
        title: h.name,
        detail: `${h.n === 1 ? "1 person waits" : `${h.n.toLocaleString("en-GB")} people wait`} to enter`,
        href: `/journeys/${h.id}?people=held`,
        asks: `Let ${h.n === 1 ? "1 person" : `${h.n.toLocaleString("en-GB")} people`} in`,
        // Nobody asked: a rule held them, and the card says which.
        askedBy: null,
        heldBy: h.by_tool === 0 ? "its daily entry limit" : h.by_tool === h.n ? "a tool's change" : "a tool's change and its daily entry limit",
        askedAt: new Date(h.first),
        askedFor: null,
        note: null,
        where: `${h.by_tool === 0 ? limit : h.by_tool === h.n ? tool : `${tool}; ${limit.charAt(0).toLowerCase()}${limit.slice(1)}`}: a person lets them in, or leaves them out`,
        decide,
        count: h.n,
      });
    }
    return out.sort((a, b) => a.askedAt.getTime() - b.askedAt.getTime());
  },

  // With no cohort read.
  async counts(dbx: DbOrTx, viewer) {
    const [row] = (await dbx.execute(sql`
      SELECT (SELECT count(*)::int FROM journey_versions v JOIN journeys j ON j.id = v.journey_id WHERE v.state = 'waiting' AND j.state <> 'archived') AS asks,
        (SELECT count(DISTINCT e.journey_id)::int FROM journey_enrolments e JOIN journeys j ON j.id = e.journey_id WHERE e.state = 'held' AND j.state <> 'archived') AS held`)) as unknown as Array<{ asks: number; held: number }>;
    const n = (row?.asks ?? 0) + (row?.held ?? 0);
    return { waiting: n, decide: viewer.kind !== "agent" && canManage(viewer) ? n : 0 };
  },
};
