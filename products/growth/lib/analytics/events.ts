import type { DbOrTx } from "@/lib/db/client";
import { websiteResultsIn } from "@/lib/revenue/results";
import { listGoals } from "./goals";
import { periodRange } from "./period";
import { readCounts } from "./query";
import type { WebsiteQuestion } from "./website";

export interface EventSeen {
  name: string;
  kind: string;
  events: number;
  pages: Array<{ path: string; events: number }>;
  /** An action goal with no property, or null. */
  goalId: string | null;
}

const idsOf = async (dbx: DbOrTx, q: WebsiteQuestion, now: Date) => {
  const range = periodRange(q.period, now);
  const base = await websiteResultsIn(dbx, q.scope, range, now);
  const ids = q.scope.kind === "site" ? [q.scope.siteId] : q.scope.kind === "all" ? base.sites.map((s) => s.id) : [];
  return { range, ids };
};

export async function eventsSeen(dbx: DbOrTx, q: WebsiteQuestion, now = new Date()): Promise<EventSeen[]> {
  const { range, ids } = await idsOf(dbx, q, now);
  if (!ids.length) return [];
  const names = await readCounts<{ name: string; kind: string; events: number }>(dbx, "event", ids, range, ["name", "kind"], ["events"]);
  const pages = await readCounts<{ name: string; path: string; events: number }>(dbx, "eventPage", ids, range, ["name", "path"], ["events"]);
  const goals = (await listGoals(dbx)).filter((g) => g.kind === "event" && !g.propKey);
  const byName = new Map<string, EventSeen>();
  for (const n of names) {
    const e = byName.get(n.name) ?? { name: n.name, kind: n.kind, events: 0, pages: [], goalId: goals.find((g) => g.eventName === n.name)?.id ?? null };
    e.events += n.events;
    byName.set(n.name, e);
  }
  for (const p of pages) byName.get(p.name)?.pages.push({ path: p.path, events: p.events });
  for (const e of byName.values()) e.pages = e.pages.sort((a, b) => b.events - a.events || a.path.localeCompare(b.path)).slice(0, 3);
  return [...byName.values()].sort((a, b) => b.events - a.events || a.name.localeCompare(b.name));
}
