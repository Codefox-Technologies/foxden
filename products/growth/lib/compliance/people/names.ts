import { inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { adAudiences, campaigns, forms, guides, journeys, pages, segments, sequences, shortLinks, surveys, topics } from "@/lib/db/schema";
import { ID_SHAPE } from "./copy";

const NAMED = { frm: forms, cmp: campaigns, jny: journeys, svy: surveys, pag: pages, top: topics, seg: segments, seq: sequences, shl: shortLinks, gde: guides, adn: adAudiences } as const;

function idsIn(v: unknown, into: Set<string>): Set<string> {
  if (typeof v === "string" && ID_SHAPE.test(v)) into.add(v);
  else if (Array.isArray(v)) for (const x of v) idsIn(x, into);
  else if (v && typeof v === "object") for (const x of Object.values(v)) idsIn(x, into);
  return into;
}

/** An id of something with no name is left out of the page; the export keeps every value whole. */
export async function namesForRows(dbx: DbOrTx, rows: ReadonlyArray<unknown>): Promise<Map<string, string>> {
  const byPrefix = new Map<keyof typeof NAMED, string[]>();
  for (const id of idsIn(rows, new Set())) {
    const prefix = id.slice(0, 3);
    if (prefix in NAMED) byPrefix.set(prefix as keyof typeof NAMED, [...(byPrefix.get(prefix as keyof typeof NAMED) ?? []), id]);
  }
  const found = await Promise.all(
    [...byPrefix].map(([prefix, ids]) => {
      const t = NAMED[prefix];
      return dbx.select({ id: t.id, name: t.name }).from(t).where(inArray(t.id, ids));
    }),
  );
  return new Map(found.flat().map((r) => [r.id, r.name]));
}
