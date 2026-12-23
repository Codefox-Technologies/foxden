import { desc, eq, isNull, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns, forms, guides, sequences, surveys, topics, trackedSites } from "@/lib/db/schema";
import { kindsHere } from "./activity/available";
import type { ActivityLists } from "./activity/kinds";
import { liveModel } from "./live";

export async function scoringChoices(dbx: DbOrTx): Promise<{ lists: ActivityLists; thresholds: Array<{ id: string; name: string }>; groups: Array<{ id: string; name: string }> }> {
  const [lists, live] = await Promise.all([activityLists(dbx), liveModel(dbx)]);
  return { lists, thresholds: (live?.model.thresholds ?? []).map((t) => ({ id: t.id, name: t.name })), groups: (live?.model.groups ?? []).map((g) => ({ id: g.id, name: g.name })) };
}

export async function activityLists(dbx: DbOrTx): Promise<ActivityLists> {
  const [c, f, g, s, t, w, q, kinds] = await Promise.all([
    dbx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(sql`${campaigns.journeyId} IS NULL AND ${campaigns.state} <> 'draft'`).orderBy(desc(campaigns.createdAt)).limit(100),
    dbx.select({ id: forms.id, name: forms.name, fields: forms.fields }).from(forms).where(isNull(forms.archivedAt)).orderBy(forms.name),
    dbx.select({ id: guides.id, name: guides.title }).from(guides).where(isNull(guides.archivedAt)).orderBy(guides.title),
    dbx.select({ id: surveys.id, name: surveys.name }).from(surveys).where(isNull(surveys.archivedAt)).orderBy(surveys.name),
    dbx.select({ id: topics.id, name: topics.name }).from(topics).where(isNull(topics.archivedAt)).orderBy(topics.name),
    dbx.select({ id: trackedSites.id, name: trackedSites.name }).from(trackedSites).where(eq(trackedSites.mode, "remember")).orderBy(trackedSites.name),
    dbx.select({ id: sequences.id, name: sequences.name }).from(sequences).where(ne(sequences.state, "archived")).orderBy(sequences.name),
    kindsHere(dbx),
  ]);
  return {
    campaigns: c,
    forms: f.map((x) => ({ id: x.id, name: x.name, fields: x.fields.map((field) => ({ key: field.key ?? field.field, label: field.label })) })),
    guides: g,
    surveys: s,
    topics: t,
    sites: w,
    sequences: q,
    unavailable: Object.fromEntries(kinds.filter((k) => !k.available).map((k) => [k.kind, k.why!])),
  };
}
