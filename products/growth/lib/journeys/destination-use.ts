import { and, inArray, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { journeys, journeyVersions } from "@/lib/db/schema";
import type { DestinationUser, DestinationUse } from "@/lib/destinations/users";
import { places, type JourneyDefinition } from "./definition";

/**
 * Removing a destination is refused while a journey not archived names it; turning it off is not (those steps then
 * pass people over, and Before it starts stops the next publish).
 */

async function naming(dbx: DbOrTx, ids: readonly string[]): Promise<Array<{ destinationId: string; journeyId: string; name: string }>> {
  if (!ids.length) return [];
  const rows = await dbx
    .select({ journeyId: journeys.id, name: journeys.name, definition: journeyVersions.definition })
    .from(journeyVersions)
    .innerJoin(journeys, sql`${journeys.id} = ${journeyVersions.journeyId}`)
    .where(and(ne(journeys.state, "archived"), inArray(journeyVersions.state, ["draft", "waiting", "live"]), sql`${journeyVersions.definition}::text LIKE '%"webhook"%'`));
  const out: Array<{ destinationId: string; journeyId: string; name: string }> = [];
  const seen = new Set<string>();
  for (const r of rows) {
    for (const p of places(r.definition as JourneyDefinition)) {
      if (p.step.kind !== "webhook" || !p.step.destination_id || !ids.includes(p.step.destination_id)) continue;
      const key = `${p.step.destination_id}|${r.journeyId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ destinationId: p.step.destination_id, journeyId: r.journeyId, name: r.name });
    }
  }
  return out;
}

export const journeysDestinationUse: DestinationUser = {
  usedBy: async (dbx, ids): Promise<DestinationUse[]> => (await naming(dbx, ids)).map((n) => ({ destinationId: n.destinationId, label: `Journey: ${n.name}`, href: `/journeys/${n.journeyId}` })),
  removeRefusal: async (dbx, id) => {
    const used = await naming(dbx, [id]);
    if (!used.length) return null;
    const names = used.map((u) => `"${u.name}"`);
    return `It is used by ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}: take the Webhook step out first.`;
  },
};
