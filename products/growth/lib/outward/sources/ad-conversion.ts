import { and, isNotNull, ne, sql } from "drizzle-orm";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { adConversions } from "@/lib/db/schema";
import { getConversion, type ConversionView } from "@/lib/paid/conversions";
import { CONVERSION_ASKS_FOR } from "@/lib/paid/words";
import type { OutwardSource, WaitingItem } from "../types";

/** A manager decides each. */
export const conversionWhere = (v: ConversionView): string => {
  const dests = v.destinations.filter((d) => !d.removed).map((d) => `${d.name} (${d.targetName})`);
  return `${v.sourceWords}, to ${dests.join(", ") || "no ad account yet"}`;
};

export const adConversionSource: OutwardSource = {
  kind: "ad_conversion",
  async waiting(dbx: DbOrTx, viewer: User): Promise<WaitingItem[]> {
    const decide = viewer.kind !== "agent" && canManage(viewer);
    const asked = await dbx.select({ id: adConversions.id }).from(adConversions).where(and(isNotNull(adConversions.askedAt), ne(adConversions.state, "archived")));
    const out: WaitingItem[] = [];
    for (const { id } of asked) {
      const v = await getConversion(dbx, id);
      if (!v?.ask) continue;
      out.push({
        kind: "ad_conversion",
        id,
        title: v.name,
        detail: v.sourceWords,
        href: `/ads/conversions/${id}`,
        asks: v.ask.for === "past_events" && v.ask.count !== null ? `Send ${v.ask.count === 1 ? "1 past event" : `${v.ask.count} past events`}` : CONVERSION_ASKS_FOR[v.ask.for],
        askedBy: v.ask.byId ? { id: v.ask.byId, name: v.ask.by ?? "A person", agent: v.ask.agent } : null,
        askedAt: v.ask.at,
        askedFor: null,
        note: v.ask.note,
        where: conversionWhere(v),
        decide,
      });
    }
    return out;
  },

  async counts(dbx: DbOrTx, viewer) {
    const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM ad_conversions WHERE asked_at IS NOT NULL AND state <> 'archived'`)) as unknown as Array<{ n: number }>;
    const n = row?.n ?? 0;
    return { waiting: n, decide: viewer.kind !== "agent" && canManage(viewer) ? n : 0 };
  },
};
