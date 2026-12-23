import { inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns, forms, guides, journeys, sequences, surveys, topics, trackedSites } from "@/lib/db/schema";
import type { MatchNames } from "./activity/match";

/** A form's fields as `<form id>:<field key>`. */
type NameRefs = Partial<Record<"campaign" | "form" | "guide" | "survey" | "topic" | "site" | "journey" | "sequence", Iterable<string | null | undefined>>>;

export async function namesOf(dbx: DbOrTx, refs: NameRefs): Promise<Record<string, string>> {
  const ids = (k: keyof NameRefs) => [...new Set([...(refs[k] ?? [])].filter((x): x is string => !!x))];
  const out: Record<string, string> = {};
  const put = (rows: Array<{ id: string; name: string }>) => {
    for (const r of rows) out[r.id] = r.name;
  };
  const [c, f, g, s, t, w, j, q] = [ids("campaign"), ids("form"), ids("guide"), ids("survey"), ids("topic"), ids("site"), ids("journey"), ids("sequence")];
  await Promise.all([
    c.length && dbx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(inArray(campaigns.id, c)).then(put),
    f.length &&
      dbx
        .select({ id: forms.id, name: forms.name, fields: forms.fields })
        .from(forms)
        .where(inArray(forms.id, f))
        .then((rows) => {
          for (const r of rows) {
            out[r.id] = r.name;
            for (const field of r.fields) out[`${r.id}:${field.key ?? field.field}`] = field.label;
          }
        }),
    g.length && dbx.select({ id: guides.id, name: guides.title }).from(guides).where(inArray(guides.id, g)).then(put),
    s.length && dbx.select({ id: surveys.id, name: surveys.name }).from(surveys).where(inArray(surveys.id, s)).then(put),
    t.length && dbx.select({ id: topics.id, name: topics.name }).from(topics).where(inArray(topics.id, t)).then(put),
    w.length && dbx.select({ id: trackedSites.id, name: trackedSites.name }).from(trackedSites).where(inArray(trackedSites.id, w)).then(put),
    j.length && dbx.select({ id: journeys.id, name: journeys.name }).from(journeys).where(inArray(journeys.id, j)).then(put),
    q.length && dbx.select({ id: sequences.id, name: sequences.name }).from(sequences).where(inArray(sequences.id, q)).then(put),
  ]);
  return out;
}

export async function namesForMatches(dbx: DbOrTx, refs: ReadonlyArray<{ what: "campaign" | "form" | "guide" | "survey" | "topic" | "site" | "sequence"; id: string }>): Promise<MatchNames> {
  const by: NameRefs = {};
  for (const r of refs) ((by[r.what] as string[] | undefined) ??= []).push(r.id);
  return namesOf(dbx, by);
}
