import { listTemplates } from "@/lib/design/templates";
import { listTopics } from "@/lib/audience/topics";
import type { DbOrTx } from "@/lib/db/client";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { forms, postSeries, socialAccounts } from "@/lib/db/schema";
import type { RoutineMakes, RoutinePlace } from "@/lib/db/schema";
import { getStudioSettings, sourceStates } from "./settings";

export async function routineFormChoices(db: DbOrTx) {
  const reach = Object.fromEntries(sourceStates(await getStudioSettings(db)).map((s) => [s.source, s.connected && s.on])) as Record<"calls" | "meetings" | "pages", boolean>;
  const [templates, topics, accounts, series, live] = await Promise.all([
    listTemplates(db),
    listTopics(db),
    db.select({ id: socialAccounts.id, network: socialAccounts.network, handle: socialAccounts.handle }).from(socialAccounts).where(and(isNull(socialAccounts.ownerId), eq(socialAccounts.state, "connected"))).orderBy(asc(socialAccounts.network)),
    db.select({ id: postSeries.id, name: postSeries.name }).from(postSeries).where(isNotNull(postSeries.weekday)).orderBy(asc(postSeries.name)),
    db.select({ id: forms.id, name: forms.name }).from(forms).where(and(isNull(forms.archivedAt), eq(forms.kind, "growth"))).orderBy(asc(forms.name)),
  ]);
  return {
    sources: reach,
    places: {
      accounts: accounts.map((a) => ({ value: a.id, label: `${a.network.charAt(0).toUpperCase()}${a.network.slice(1)}, ${a.handle}` })),
      series: series.map((x) => ({ value: x.id, label: x.name })),
      forms: live.map((f) => ({ value: f.id, label: f.name })),
    },
    starts: {
      templates: templates.map((t) => ({ value: `template:${t.id}`, label: t.name })),
      topics: topics.map((t) => ({ value: `topic:${t.id}`, label: t.name })),
    },
  };
}

export function placeValues(makes: RoutineMakes, place: RoutinePlace | null) {
  return {
    makes,
    postTo: place && "series_id" in place ? ("series" as const) : ("accounts" as const),
    accountIds: place && "account_ids" in place ? place.account_ids : [],
    seriesId: place && "series_id" in place ? place.series_id : "",
    formId: place && "form_id" in place ? (place.form_id ?? "") : "",
  };
}
